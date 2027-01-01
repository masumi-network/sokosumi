"use client";

import type { SeoConnectionStatus } from "@sokosumi/core-client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { useActiveRef } from "@/hooks/effects/use-active-ref";
import {
  type ActionError,
  toActionRejectionError,
} from "@/lib/actions/errors/action-error";
import {
  connectSeoStatisticsAction,
  disconnectSeoStatisticsAction,
  finalizeSeoStatisticsAction,
  saveSeoConnectionKeyAction,
} from "@/lib/actions/seo-connections/action";
import { useSession } from "@/lib/auth/auth.client";
import type { ComposioConnectionOutcome } from "@/lib/composio/use-composio-connection";
import { useComposioOAuthPopup } from "@/lib/composio/use-composio-oauth-popup";
import {
  seoConnectionCallbackUrl,
  seoConnectionErrorKey,
  seoKeyErrorMessage,
} from "@/lib/seo/connection-callback";
import {
  SEO_CONNECTION_NAMES,
  type SeoConnectionProvider,
  seoConnectionMessage,
  seoKeyProviderSchema,
} from "@/lib/seo/connection-provider";
import { seoViewerHeaders } from "@/lib/seo/owner";

/** The Google account behind a connected source, when Core could read it. */
export type SeoGoogleAccount = NonNullable<SeoConnectionStatus["account"]>;

/** The account of a connected source. Another state has none to show. */
export function seoConnectionAccount(
  status: SeoConnectionStatus | undefined,
): SeoGoogleAccount | null {
  return status?.status === "connected" ? (status.account ?? null) : null;
}
export type SeoConnectionAction = "connect" | "resume" | "save" | "disconnect";

/** The saved state of one connection. Every reader of a provider shares one request. */
export function useSeoConnectionStatus(
  provider: SeoConnectionProvider,
  enabled = true,
) {
  const { data: session } = useSession();
  const queryKey = [
    "seo-connection",
    session?.session.activeOrganizationId,
    session?.user.id,
    provider,
  ];
  const status = useQuery<SeoConnectionStatus>({
    queryKey,
    enabled: enabled && Boolean(session?.user.id),
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/seo/connections/${provider}`, {
        signal,
        headers: seoViewerHeaders(
          session?.user.id,
          session?.session.activeOrganizationId,
        ),
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!response.ok) throw new Error("SEO connection unavailable");
      return response.json();
    },
    refetchOnWindowFocus: true,
  });
  return { status, queryKey };
}

/**
 * Whether a key connects at least one analytics source. Undefined until every status was read; a read that
 * failed counts as not connected, so it never hides a missing source.
 */
export function useSeoKeySources(enabled: boolean) {
  const statuses = [
    useSeoConnectionStatus("plausible", enabled).status,
    useSeoConnectionStatus("umami", enabled).status,
    useSeoConnectionStatus("vercel_analytics", enabled).status,
    useSeoConnectionStatus("cloudflare_analytics", enabled).status,
  ];
  const connected = statuses.some(
    (status) => status.data?.status === "connected",
  );
  return {
    connected:
      connected ||
      (statuses.some((status) => status.isPending) ? undefined : false),
    /** Changes when a source gets another key, connects or disconnects. */
    version: statuses
      .map((status) => status.data?.connectionVersion ?? status.data?.status)
      .join(),
  };
}

export type SeoConnection = ReturnType<typeof useSeoConnection>;

/** What a connection asks of the reader next, and the note that says why. */
export function seoConnectionStep(
  { status: { data }, busy, waiting, replacing }: SeoConnection,
  /** The view owns the account, so its restart stays in view for the whole switch. */
  ownsAccount: boolean,
) {
  // A switch of the connected account that waits offers a restart, not the account.
  const switching =
    data?.status === "connected" &&
    (waiting || replacing || (ownsAccount && busy === "connect"));
  // A pending approval offers one action: its retry while it can resume, else a new connection.
  // A new connection that starts keeps its pressed button, so focus stays on it.
  const resumable = Boolean(
    data?.canResume &&
      data.pendingConnectionId &&
      !waiting &&
      busy !== "connect",
  );
  const pending = data?.status === "pending";
  const expired = data?.status === "needs_reconnect";
  return {
    switching,
    action: resumable
      ? ("resume" as const)
      : // Approval runs in a Google window, waits for a retry, or replaces the account: start over.
        pending || waiting || switching
        ? ("restart" as const)
        : expired
          ? ("reconnect" as const)
          : ("connect" as const),
    // One note at a time: the window that waits says more than the saved state.
    note: waiting
      ? ("waiting" as const)
      : pending
        ? resumable
          ? ("pending" as const)
          : ("pendingRestart" as const)
        : expired
          ? ("needsReconnect" as const)
          : null,
  };
}

export function useSeoConnection(
  provider: SeoConnectionProvider,
  onConnected?: () => void,
) {
  const translate = useTranslations("App.Seo.connections");
  const seo = useTranslations("App.Seo");
  const t = (key: string, values: { provider: string }) =>
    translate(seoConnectionMessage(provider, key), values);
  const { data: session } = useSession();
  const queryClient = useQueryClient();
  const { runPopupOAuth } = useComposioOAuthPopup();
  // The action in flight, so only the pressed button shows and announces progress.
  const [busy, setBusy] = useState<SeoConnectionAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  // A Google window of this page waits for approval. The page cannot see whether
  // that window is still open, so a new connection may replace it.
  const [waiting, setWaiting] = useState(false);
  const waitingRef = useRef(false);
  // A new connection replaces one that waits. Until its window opens, the restart
  // stays in view: the control that took the press keeps focus.
  const [replacing, setReplacing] = useState(false);
  // Each connection gets a number: a replaced one must not change the state of the next.
  const runRef = useRef(0);
  const alive = useActiveRef();
  const actor = {
    viewerId: session?.user.id ?? "",
    organizationId: session?.session.activeOrganizationId ?? null,
  };
  const { status, queryKey } = useSeoConnectionStatus(provider);
  // No alive check: a page hidden by Activity keeps its state, and a cancelled
  // approval must not read as one that waits when the page shows again.
  function setWaitingFor(run: number, value: boolean) {
    if (runRef.current !== run) return;
    waitingRef.current = value;
    setWaiting(value);
    if (value) setReplacing(false);
  }
  async function connect() {
    if (busyRef.current && !waitingRef.current) return;
    const run = ++runRef.current;
    const current = () => alive.current && runRef.current === run;
    setReplacing(busyRef.current);
    busyRef.current = true;
    setWaitingFor(run, false);
    setError(null);
    try {
      const popup = await runPopupOAuth(
        async (
          flow,
        ): Promise<ComposioConnectionOutcome<SeoConnectionStatus>> => {
          setBusy("connect");
          const initiation = await connectSeoStatisticsAction({
            ...actor,
            provider,
            callbackUrl: seoConnectionCallbackUrl({
              origin: window.location.origin,
              search: window.location.search,
              provider,
              ...actor,
              nonce: flow.nonce,
            }),
          });
          if (!current()) return { kind: "cancelled" };
          if (!initiation.ok)
            return {
              kind: "failed",
              stage: "initiate",
              error: initiation.error,
            };
          flow.navigate(initiation.value.redirectUrl);
          setWaitingFor(run, true);
          const callback = await flow.waitForCallback();
          setWaitingFor(run, false);
          if (!current() || callback.kind === "cancelled")
            return { kind: "cancelled" };
          if (callback.kind === "timeout") return { kind: "timeout" };
          if (
            callback.payload.status === "error" ||
            (callback.payload.connectionId &&
              callback.payload.connectionId !== initiation.value.connectionId)
          )
            return { kind: "failed", stage: "provider_callback", error: null };
          // The native callback completes consent. Recheck this exact owned account
          // before changing the opener's private cache or announcing success.
          const result = await finalizeSeoStatisticsAction({
            ...actor,
            provider,
            connectionId: initiation.value.connectionId,
          });
          if (!current()) return { kind: "cancelled" };
          return result.ok
            ? { kind: "connected", value: result.value }
            : { kind: "failed", stage: "finalize", error: result.error };
        },
        { replace: true },
      );
      if (!current()) return;
      const outcome =
        popup.kind === "completed" ? popup.value : { kind: popup.kind };
      if (outcome.kind === "connected") {
        queryClient.setQueryData(queryKey, outcome.value);
        // Before the wait: the new status can remove this control from the view.
        onConnected?.();
        await queryClient.invalidateQueries({ queryKey: ["seo-properties"] });
      } else if (outcome.kind !== "cancelled") {
        const name = status.data?.name ?? SEO_CONNECTION_NAMES[provider];
        const key =
          outcome.kind === "popup_blocked"
            ? "popupBlocked"
            : outcome.kind === "timeout"
              ? "timeout"
              : "connectFailed";
        const detail =
          outcome.kind === "failed"
            ? seoConnectionErrorKey(outcome.error)
            : key;
        setError(t(detail, { provider: name }));
        await status.refetch();
      }
    } catch (error) {
      if (current())
        setError(
          t(seoConnectionErrorKey(toActionRejectionError(error)), {
            provider: status.data?.name ?? SEO_CONNECTION_NAMES[provider],
          }),
        );
    } finally {
      if (runRef.current === run) {
        busyRef.current = false;
        setWaitingFor(run, false);
        setReplacing(false);
        setBusy(null);
      }
    }
  }
  async function resume() {
    const connectionId = status.data?.pendingConnectionId;
    if (!connectionId || busyRef.current) return;
    busyRef.current = true;
    setBusy("resume");
    setError(null);
    let refresh = false;
    let closed = false;
    try {
      const result = await finalizeSeoStatisticsAction({
        ...actor,
        provider,
        connectionId,
      });
      if (!alive.current) return;
      if (!result.ok) {
        const key = seoConnectionErrorKey(result.error);
        // Google ended this approval: Core closes it, and the control offers a new connection.
        closed = key === "consentFailed";
        setError(
          t(
            closed
              ? "approvalEnded"
              : key === "activationPending"
                ? "notReadyYet"
                : key,
            { provider: status.data?.name ?? SEO_CONNECTION_NAMES[provider] },
          ),
        );
        // The attempt can have expired, or another window can have finished it.
        refresh = true;
        return;
      }
      // A status read from an earlier retry must not bring back the pending approval.
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData(queryKey, result.value);
      // Before the wait: the new status can remove this control from the view.
      onConnected?.();
      await queryClient.invalidateQueries({ queryKey: ["seo-properties"] });
    } catch (error) {
      if (alive.current)
        setError(
          t(seoConnectionErrorKey(toActionRejectionError(error)), {
            provider: status.data?.name ?? SEO_CONNECTION_NAMES[provider],
          }),
        );
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(null);
      // After busy clears: a button that the new status swaps in is enabled, so it keeps focus.
      // The closed approval leaves the cache too, so a failed refresh cannot offer its retry again.
      if (closed)
        queryClient.setQueryData(queryKey, (current: typeof status.data) =>
          current?.pendingConnectionId === connectionId
            ? { ...current, canResume: false }
            : current,
        );
      if (refresh)
        void status.refetch().then(({ data }) => {
          // An account in view, or an attempt that can no longer resume, ends the retry's error.
          // An ended approval keeps its error: the control alone does not say what happened.
          const resumable =
            data?.canResume && data.pendingConnectionId === connectionId;
          if (
            alive.current &&
            !closed &&
            (data?.status === "connected" || !resumable)
          )
            setError(null);
        });
    }
  }
  /** Saves a key, or puts another one in its place. True when the source is connected. */
  async function saveKey(input: { key: string; address?: string }) {
    const source = seoKeyProviderSchema.safeParse(provider);
    if (!source.success || busyRef.current) return false;
    busyRef.current = true;
    setBusy("save");
    setError(null);
    const failed = (error: ActionError) =>
      setError(
        seo(seoKeyErrorMessage(source.data, error), {
          provider: SEO_CONNECTION_NAMES[provider],
        }),
      );
    try {
      const result = await saveSeoConnectionKeyAction({
        ...actor,
        provider,
        ...input,
      });
      if (!alive.current) return false;
      if (!result.ok) {
        failed(result.error);
        return false;
      }
      // A status read from before the save must not bring back the old state.
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData(queryKey, result.value);
      return true;
    } catch (error) {
      if (alive.current) failed(toActionRejectionError(error));
      return false;
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(null);
    }
  }
  async function disconnect() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy("disconnect");
    setError(null);
    try {
      const result = await disconnectSeoStatisticsAction({
        ...actor,
        provider,
      });
      if (!alive.current) return;
      if (!result.ok) {
        setError(
          t("disconnectFailed", {
            provider: status.data?.name ?? SEO_CONNECTION_NAMES[provider],
          }),
        );
        return;
      }
      // The account is gone. A read that fails must not keep the old answer in view.
      if ((await status.refetch()).isError)
        await queryClient.resetQueries({ queryKey, exact: true });
      await queryClient.invalidateQueries({ queryKey: ["seo-properties"] });
    } catch {
      if (alive.current)
        setError(
          t("disconnectFailed", {
            provider: status.data?.name ?? SEO_CONNECTION_NAMES[provider],
          }),
        );
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(null);
    }
  }
  return {
    status,
    busy,
    waiting,
    replacing,
    error,
    connect,
    resume,
    saveKey,
    clearError: () => setError(null),
    disconnect,
  };
}
