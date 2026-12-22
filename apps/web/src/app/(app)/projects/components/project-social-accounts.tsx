"use client";

import type {
  ProjectSocialConnection,
  SocialAccountChoice,
  SocialAccountChoices,
  SocialQueueSlots,
} from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import {
  Link2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  RotateCcw,
  TriangleAlert,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { SocialAccountsSkeleton } from "@/app/social/components/social-loading-skeleton";
import { EmptyState } from "@/components/common/empty-state";
import { AccountChipMark } from "@/components/social-account-chip-mark";
import {
  SOCIAL_PROVIDERS,
  socialProvidersEnabledFirst,
} from "@/components/social-providers";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSocialProviderAvailability } from "@/contexts/social-provider-availability-context";
import { useProjectSocialAccountsMountedRef } from "@/hooks/effects/use-project-social-accounts-mounted-ref";
import type { ActionError } from "@/lib/actions/errors/action-error";
import {
  disconnectProjectSocialConnection,
  finalizeProjectSocialConnection,
  initiateProjectSocialConnection,
  refreshProjectSocialAccountStatistics,
} from "@/lib/actions/project/action";
import {
  type ComposioConnectionStage,
  useComposioConnection,
  type ZernioSignIn,
} from "@/lib/composio/use-composio-connection";
import { cn } from "@/lib/utils";
import { SocialAccountChoiceDialog } from "./social-account-choice-dialog";
import { ProjectSocialQueueSlots } from "./social-posts/project-social-queue-slots";
import type { SocialReconnection } from "./social-posts/social-reconnection";

interface ProjectSocialAccountsProps {
  queueSlots?: SocialQueueSlots;
  connections: ProjectSocialConnection[];
  projectId: string;
  /** Closing or closed projects cannot add or replace accounts. */
  connectDisabled?: boolean;
  /** A CMO Project: CMO connects its accounts, so the list is read-only. */
  readOnly?: boolean;
  reconnections?: SocialReconnection[];
  onReconnected?: (
    connection: ProjectSocialConnection,
    previousConnectionId?: string,
  ) => void;
}

interface PendingConfirmation {
  action: "replace" | "disconnect";
  connection: ProjectSocialConnection;
}

interface Feedback {
  kind: "error" | "success" | "warning";
  message: string;
}

type OAuthAction = "connect" | "reconnect" | "replace";

/** A sign-in that reached several accounts and waits for the person's pick. */
interface PendingChoice {
  action: OAuthAction;
  socialConnectionId?: string;
  provider: ProjectSocialConnection["provider"];
  connectionId: string;
  signIn: ZernioSignIn;
  choices: SocialAccountChoice[];
}

function isAccountChoices(
  value: ProjectSocialConnection | SocialAccountChoices,
): value is SocialAccountChoices {
  return "choices" in value;
}

const STATUS_TRANSLATION_KEYS: Record<
  ProjectSocialConnection["status"],
  | "status.active"
  | "status.disconnected"
  | "status.pending"
  | "status.reauthorization_required"
> = {
  active: "status.active",
  pending: "status.pending",
  reauthorization_required: "status.reauthorization_required",
  disconnected: "status.disconnected",
};

function formatHandle(
  handle: string | null,
  provider: ProjectSocialConnection["provider"],
): string | null {
  if (!handle) return null;
  if (provider !== "x" && provider !== "instagram") return handle;
  return handle.startsWith("@") ? handle : `@${handle}`;
}

function normalizeAccountLabel(value: string): string {
  return value.trim().replace(/^@+/, "").toLowerCase();
}

function accountLabels(
  connection: ProjectSocialConnection,
  formattedHandle: string,
): { primary: string; secondaryHandle: string | null } {
  const displayName = connection.displayName?.trim() ?? "";
  if (!displayName) {
    return { primary: formattedHandle, secondaryHandle: null };
  }

  const rawHandle = connection.externalHandle?.trim() ?? "";
  if (
    normalizeAccountLabel(displayName) === normalizeAccountLabel(rawHandle) ||
    normalizeAccountLabel(displayName) ===
      normalizeAccountLabel(formattedHandle)
  ) {
    return { primary: formattedHandle, secondaryHandle: null };
  }

  return {
    primary: displayName,
    secondaryHandle: rawHandle ? formattedHandle : null,
  };
}

function accountName(
  connection: ProjectSocialConnection,
  unknownHandle: string,
): string {
  return accountLabels(
    connection,
    formatHandle(connection.externalHandle, connection.provider) ??
      unknownHandle,
  ).primary;
}

function isExpiredIntentError(error: ActionError): boolean {
  return error.message?.toLowerCase().includes("unknown or expired") ?? false;
}

export function ProjectSocialAccounts({
  connections,
  projectId,
  queueSlots,
  connectDisabled = false,
  readOnly = false,
  reconnections,
  onReconnected,
}: ProjectSocialAccountsProps) {
  const { enabledProviders, isProviderEnabled } =
    useSocialProviderAvailability();
  const router = useRouter();
  const t = useTranslations("App.Projects.ProjectSocialAccounts");
  const postsT = useTranslations("App.Projects.SocialPosts");
  const { connect } = useComposioConnection();
  const disconnectInFlightRef = useRef(false);
  const isMountedRef = useRef(false);
  // Replace and Disconnect open from a row menu that is gone by the time the
  // dialog closes, so focus goes back to that row's menu trigger by hand.
  const actionTriggersRef = useRef(new Map<string, HTMLButtonElement>());
  const confirmationTriggerRef = useRef<HTMLButtonElement | null>(null);
  const headingRef = useRef<HTMLElement | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  // The provider being connected, or the connection being changed.
  const [pendingTarget, setPendingTarget] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<
    "disconnect" | "startOver" | "sync" | OAuthAction | null
  >(null);
  const [pendingConfirmation, setPendingConfirmation] =
    useState<PendingConfirmation | null>(null);
  const [pendingChoice, setPendingChoice] = useState<PendingChoice | null>(
    null,
  );
  const [choosing, setChoosing] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const isBusy = pendingAction !== null || refreshing;

  function refreshAccounts(): void {
    startRefresh(() => router.refresh());
  }

  useProjectSocialAccountsMountedRef(isMountedRef);

  function showFeedback(nextFeedback: Feedback): void {
    if (!isMountedRef.current) return;
    setFeedback(nextFeedback);
    if (nextFeedback.kind === "error") {
      toast.error(nextFeedback.message);
      return;
    }
    if (nextFeedback.kind === "warning") {
      toast.warning(nextFeedback.message);
      return;
    }
    toast.success(nextFeedback.message);
  }

  function finishAction(): void {
    if (isMountedRef.current) {
      setPendingAction(null);
      setPendingTarget(null);
    }
  }

  function showActionError(error: ActionError | null, fallback: string): void {
    if (!error) {
      showFeedback({ kind: "error", message: fallback });
      return;
    }
    const message = error.message?.toLowerCase();
    showFeedback({
      kind: "error",
      message:
        error.kind === CORE_API_ERROR_KINDS.INTEGRATION_NOT_CONFIGURED
          ? t("errors.notConfigured")
          : isExpiredIntentError(error)
            ? t("errors.intent")
            : message?.includes("already connected")
              ? t("errors.duplicate")
              : message?.includes("reconnect must match")
                ? t("errors.reconnectMismatch")
                : error.kind ===
                    CORE_API_ERROR_KINDS.SOCIAL_FACEBOOK_PAGE_REQUIRED
                  ? t("errors.facebookPage")
                  : error.kind ===
                      CORE_API_ERROR_KINDS.SOCIAL_YOUTUBE_CHANNEL_REQUIRED
                    ? t("errors.youtubeChannel")
                    : error.kind ===
                        CORE_API_ERROR_KINDS.SOCIAL_YOUTUBE_QUOTA_EXCEEDED
                      ? t("errors.youtubeBusy")
                      : fallback,
    });
  }

  async function startOAuth(
    action: OAuthAction,
    socialConnectionId?: string,
    provider?: ProjectSocialConnection["provider"],
  ): Promise<void> {
    const targetProvider =
      provider ??
      connections.find((connection) => connection.id === socialConnectionId)
        ?.provider;
    if (!targetProvider || !isProviderEnabled(targetProvider)) return;
    // What the popup brought back, kept for a second finalize with the pick.
    const lastSignIn: {
      current: { connectionId: string; signIn: ZernioSignIn } | null;
    } = { current: null };
    const outcome = await connect({
      onStart: () => {
        setFeedback(null);
        setPendingAction(action);
        setPendingTarget(socialConnectionId ?? provider ?? null);
      },
      initiate: () =>
        initiateProjectSocialConnection({
          projectId,
          action,
          accountChoice: true,
          // Zernio returns to this origin; Composio ignores the address.
          ...(targetProvider === "tiktok" || targetProvider === "linkedin"
            ? {
                callbackUrl: new URL("/zernio/callback", window.location.origin)
                  .href,
              }
            : {}),
          ...(provider ? { provider } : {}),
          ...(action !== "connect" && socialConnectionId
            ? { socialConnectionId }
            : {}),
        }),
      finalize: (connectionId, signIn) => {
        lastSignIn.current = { connectionId, signIn };
        return finalizeProjectSocialConnection({
          projectId,
          connectionId,
          ...signIn,
          // Core asks only when the sign-in reaches several accounts.
          offerChoice: true,
        });
      },
    });

    if (outcome.kind === "in_flight") {
      showFeedback({ kind: "error", message: t("errors.inFlight") });
      return;
    }
    if (outcome.kind === "popup_blocked") {
      showFeedback({ kind: "error", message: t("errors.popupBlocked") });
      return;
    }

    if (outcome.kind === "connected") {
      const signIn = lastSignIn.current;
      if (!isAccountChoices(outcome.value)) {
        showConnected(outcome.value, action, socialConnectionId);
      } else if (signIn && isMountedRef.current) {
        // The pick finishes the connection; the busy state stays until then.
        setPendingChoice({
          action,
          socialConnectionId,
          provider: targetProvider,
          ...signIn,
          choices: outcome.value.choices,
        });
        return;
      } else {
        showFeedback({ kind: "error", message: t("errors.finalize") });
      }
    } else if (outcome.kind === "timeout") {
      showFeedback({ kind: "error", message: t("errors.timeout") });
    } else if (outcome.kind === "failed") {
      showFailure(outcome.stage, outcome.error);
    }
    // Replacing disconnects the old account when it starts, so the list is
    // stale however the flow ended.
    if (action === "replace" || outcome.kind === "connected") {
      refreshAccounts();
    }
    finishAction();
  }

  function showConnected(
    connection: ProjectSocialConnection,
    action: OAuthAction,
    socialConnectionId?: string,
  ): void {
    showFeedback({
      kind: "success",
      message: t("success.connected", {
        account: accountName(connection, t("unknownHandle")),
      }),
    });
    if (action === "reconnect" || reconnections) {
      onReconnected?.(connection, socialConnectionId);
    }
  }

  async function handleChoose(accountChoiceId: string): Promise<void> {
    const choice = pendingChoice;
    if (!choice || choosing) return;
    setChoosing(true);
    try {
      const result = await finalizeProjectSocialConnection({
        projectId,
        connectionId: choice.connectionId,
        ...choice.signIn,
        accountChoiceId,
        offerChoice: true,
      });
      if (!result.ok) {
        showActionError(result.error, t("errors.finalize"));
      } else if (isAccountChoices(result.value)) {
        showFeedback({ kind: "error", message: t("errors.finalize") });
      } else {
        showConnected(result.value, choice.action, choice.socialConnectionId);
      }
    } catch {
      showFeedback({ kind: "error", message: t("errors.finalize") });
    } finally {
      endChoice();
    }
  }

  /** Nothing was kept for a sign-in nobody finished picking for. */
  function endChoice(): void {
    if (!isMountedRef.current) return;
    setChoosing(false);
    setPendingChoice(null);
    refreshAccounts();
    finishAction();
  }

  function showFailure(
    stage: ComposioConnectionStage,
    error: ActionError | null,
  ): void {
    switch (stage) {
      case "provider_callback":
        showFeedback({ kind: "error", message: t("errors.providerCallback") });
        return;
      case "legacy_callback":
        showFeedback({ kind: "error", message: t("errors.legacyCallback") });
        return;
      case "initiate":
        showActionError(error, t("errors.intent"));
        return;
      case "verify":
        showActionError(error, t("errors.verifier"));
        return;
      default:
        showActionError(error, t("errors.finalize"));
    }
  }

  async function handleSyncNow(
    connection: ProjectSocialConnection,
  ): Promise<void> {
    if (isBusy) {
      showFeedback({ kind: "error", message: t("errors.inFlight") });
      return;
    }

    setFeedback(null);
    setPendingAction("sync");
    setPendingTarget(connection.id);
    try {
      const result = await refreshProjectSocialAccountStatistics({
        projectId,
        connectionId: connection.id,
      });
      if (!result.ok) {
        showFeedback({ kind: "error", message: t("errors.sync") });
        return;
      }
      showFeedback({
        kind: "success",
        message: t("success.syncStarted"),
      });
    } catch {
      showFeedback({ kind: "error", message: t("errors.sync") });
    } finally {
      finishAction();
    }
  }

  async function handleDisconnect(
    connection: ProjectSocialConnection,
  ): Promise<void> {
    if (disconnectInFlightRef.current || isBusy) {
      showFeedback({ kind: "error", message: t("errors.inFlight") });
      return;
    }

    disconnectInFlightRef.current = true;
    setFeedback(null);
    setPendingAction("disconnect");
    setPendingTarget(connection.id);
    try {
      const result = await disconnectProjectSocialConnection({
        projectId,
        socialConnectionId: connection.id,
      });
      if (!result.ok) {
        showActionError(result.error, t("errors.disconnect"));
        return;
      }

      showFeedback({
        kind: "success",
        message: t("success.disconnected", {
          account: accountName(connection, t("unknownHandle")),
        }),
      });
      if (result.value.providerRevocation === "failed") {
        showFeedback({
          kind: "warning",
          message: t("warning.providerRevocationFailed"),
        });
      }
      refreshAccounts();
    } catch {
      showFeedback({ kind: "error", message: t("errors.disconnect") });
    } finally {
      disconnectInFlightRef.current = false;
      finishAction();
    }
  }

  async function handleStartOver(
    connection: ProjectSocialConnection,
  ): Promise<void> {
    if (connectDisabled || !isProviderEnabled(connection.provider)) return;
    if (disconnectInFlightRef.current || isBusy) {
      showFeedback({ kind: "error", message: t("errors.inFlight") });
      return;
    }

    disconnectInFlightRef.current = true;
    setFeedback(null);
    setPendingAction("startOver");
    setPendingTarget(connection.id);

    let disconnected = false;
    try {
      const result = await disconnectProjectSocialConnection({
        projectId,
        socialConnectionId: connection.id,
      });
      if (!result.ok) {
        showActionError(result.error, t("errors.disconnect"));
        return;
      }
      disconnected = true;
    } catch {
      showFeedback({ kind: "error", message: t("errors.disconnect") });
      return;
    } finally {
      disconnectInFlightRef.current = false;
      finishAction();
    }

    if (!disconnected) return;

    await startOAuth("connect", undefined, connection.provider);
    refreshAccounts();
  }

  function requestConfirmation(
    action: PendingConfirmation["action"],
    connection: ProjectSocialConnection,
  ): void {
    confirmationTriggerRef.current =
      actionTriggersRef.current.get(connection.id) ?? null;
    setPendingConfirmation({ action, connection });
  }

  function handleConfirmation(): void {
    const confirmation = pendingConfirmation;
    if (!confirmation) return;

    setPendingConfirmation(null);
    if (confirmation.action === "disconnect") {
      void handleDisconnect(confirmation.connection);
      return;
    }
    void startOAuth("replace", confirmation.connection.id);
  }

  const confirmationIsDisconnect = pendingConfirmation?.action === "disconnect";
  const listedConnections = connections.filter(
    (connection) => connection.status !== "disconnected",
  );
  const confirmationAccount = pendingConfirmation
    ? accountLabels(
        pendingConfirmation.connection,
        formatHandle(
          pendingConfirmation.connection.externalHandle,
          pendingConfirmation.connection.provider,
        ) ?? t("unknownHandle"),
      ).primary
    : "";

  if (reconnections) {
    return (
      <ul className="grid gap-2" aria-label={postsT("reconnection.accounts")}>
        {reconnections.map(({ connection, affectedPosts }) => (
          <li
            key={connection.id}
            className="bg-card-background flex flex-wrap items-center gap-3 rounded-lg p-3"
            data-testid={`social-reconnect-${connection.id}`}
          >
            <AccountChipMark
              avatarUrl={connection.avatarUrl}
              provider={connection.provider}
            />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium break-words">
                {postsT("reconnection.title", {
                  account:
                    formatHandle(
                      connection.externalHandle,
                      connection.provider,
                    ) ??
                    connection.displayName ??
                    t("unknownHandle"),
                })}
              </p>
              {affectedPosts.length > 0 ? (
                <p className="text-muted-foreground text-xs">
                  {postsT("reconnection.affected", {
                    count: affectedPosts.length,
                  })}
                </p>
              ) : null}
            </div>
            {!isProviderEnabled(connection.provider) ? (
              <Badge variant="secondary">{t("comingSoon")}</Badge>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-11 md:h-8"
              disabled={
                isBusy ||
                connectDisabled ||
                !isProviderEnabled(connection.provider)
              }
              loading={pendingTarget === connection.id}
              onClick={() =>
                void startOAuth(
                  connection.status === "disconnected"
                    ? "connect"
                    : "reconnect",
                  connection.id,
                  connection.status === "disconnected"
                    ? connection.provider
                    : undefined,
                )
              }
            >
              <RefreshCw className="size-4" aria-hidden />
              {t("reconnect")}
            </Button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section
      ref={headingRef}
      tabIndex={-1}
      aria-label={t("title")}
      className="space-y-4"
      data-testid="project-social-accounts"
      id="social-accounts"
    >
      {readOnly ? null : (
        <div className="flex items-center justify-end gap-4">
          {connectDisabled ? (
            <p className="text-muted-foreground me-auto text-sm">
              {t("projectClosed")}
            </p>
          ) : null}
          <DropdownMenu>
            {/* Disabled on the trigger, not the button: a loading button drops
              native `disabled`, and only the trigger's own flag stops Radix
              from opening the menu. */}
            <DropdownMenuTrigger asChild disabled={isBusy || connectDisabled}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-11 shrink-0 md:h-8"
                loading={pendingAction === "connect"}
              >
                <Plus className="size-4" aria-hidden />
                {t("connectAccount")}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {socialProvidersEnabledFirst(enabledProviders).map((provider) => {
                const { id, name, Icon } = provider;
                const comingSoon = !isProviderEnabled(provider.id);
                return (
                  <DropdownMenuItem
                    key={id}
                    className="min-h-11"
                    aria-label={
                      comingSoon
                        ? t("connectComingSoon", { provider: name })
                        : t("connect", { provider: name })
                    }
                    disabled={comingSoon}
                    onSelect={() => {
                      void startOAuth("connect", undefined, id);
                    }}
                  >
                    <Icon
                      className={cn("size-4", comingSoon && "grayscale")}
                      aria-hidden
                    />
                    {name}
                    {comingSoon ? (
                      <Badge variant="secondary" className="ms-auto">
                        {t("comingSoon")}
                      </Badge>
                    ) : null}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      {feedback ? (
        <p
          className={
            feedback.kind === "error"
              ? "text-destructive text-sm"
              : "text-foreground text-sm"
          }
          role={feedback.kind === "error" ? "alert" : "status"}
        >
          {feedback.message}
        </p>
      ) : null}

      {refreshing || (isBusy && listedConnections.length === 0) ? (
        <div role="status" aria-busy="true" aria-label={postsT("loading")}>
          <div aria-hidden>
            <SocialAccountsSkeleton />
          </div>
        </div>
      ) : listedConnections.length > 0 ? (
        <ul className="divide-y rounded-lg border">
          {listedConnections.map((connection) => {
            const provider = SOCIAL_PROVIDERS.find(
              ({ id }) => id === connection.provider,
            );
            const providerName = provider?.name ?? connection.provider;
            const comingSoon = !isProviderEnabled(connection.provider);
            const formattedHandle = formatHandle(
              connection.externalHandle,
              connection.provider,
            );
            const { primary, secondaryHandle } = accountLabels(
              connection,
              formattedHandle ?? t("unknownHandle"),
            );
            const canReconnect =
              connection.status === "reauthorization_required";
            const isWarningStatus =
              canReconnect || connection.status === "pending";
            const canStartOver = connection.status === "pending";
            const canReplace =
              !comingSoon &&
              !connectDisabled &&
              (connection.status === "active" || canReconnect);
            const canDisconnect = connection.status !== "disconnected";
            const isRowPending =
              pendingAction !== "connect" && pendingTarget === connection.id;

            return (
              <li
                key={connection.id}
                className="flex flex-wrap items-center gap-3 p-3"
                data-testid={`project-social-connection-${connection.id}`}
              >
                <AccountChipMark
                  avatarUrl={connection.avatarUrl}
                  provider={connection.provider}
                />
                <div className="min-w-40 flex-1">
                  <p className="truncate text-sm font-medium">{primary}</p>
                  <p className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-xs">
                    {secondaryHandle ? <span>{secondaryHandle}</span> : null}
                    <span>{t("account", { provider: providerName })}</span>
                    {connection.personalProfile ? (
                      <span data-testid="linkedin-personal-profile">
                        {t("personalProfile")}
                      </span>
                    ) : null}
                    {comingSoon ? (
                      <Badge variant="secondary">{t("comingSoon")}</Badge>
                    ) : null}
                    <span
                      className={cn(
                        "inline-flex items-center gap-1",
                        isWarningStatus && "text-foreground",
                      )}
                    >
                      {isWarningStatus ? (
                        <TriangleAlert className="size-3" aria-hidden />
                      ) : (
                        <span
                          aria-hidden
                          className={cn(
                            "size-1.5 rounded-full",
                            connection.status === "active"
                              ? "bg-semantic-success"
                              : "bg-muted-foreground",
                          )}
                        />
                      )}
                      {t(STATUS_TRANSLATION_KEYS[connection.status])}
                    </span>
                  </p>
                </div>
                {readOnly ? null : (
                  <div className="ms-auto flex items-center gap-2">
                    {canReconnect ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-11 md:h-8"
                        disabled={isBusy || connectDisabled || comingSoon}
                        loading={isRowPending && pendingAction === "reconnect"}
                        onClick={() => {
                          void startOAuth("reconnect", connection.id);
                        }}
                      >
                        <RefreshCw className="size-4" aria-hidden />
                        {t("reconnect")}
                      </Button>
                    ) : null}
                    {canStartOver ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isBusy || connectDisabled || comingSoon}
                        loading={isRowPending && pendingAction === "startOver"}
                        onClick={() => {
                          void handleStartOver(connection);
                        }}
                      >
                        <RotateCcw className="size-4" aria-hidden />
                        {t("startOver")}
                      </Button>
                    ) : null}
                    {canDisconnect ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild disabled={isBusy}>
                          <Button
                            ref={(node) => {
                              if (node) {
                                actionTriggersRef.current.set(
                                  connection.id,
                                  node,
                                );
                              } else {
                                actionTriggersRef.current.delete(connection.id);
                              }
                            }}
                            type="button"
                            variant="ghost"
                            size="icon"
                            loading={
                              isRowPending &&
                              pendingAction !== "reconnect" &&
                              pendingAction !== "startOver"
                            }
                            aria-label={t("actions", { account: primary })}
                          >
                            <MoreHorizontal className="size-4" aria-hidden />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {connection.status === "active" ? (
                            <DropdownMenuItem
                              className="min-h-11"
                              onSelect={() => {
                                void handleSyncNow(connection);
                              }}
                            >
                              {t("syncNow")}
                            </DropdownMenuItem>
                          ) : null}
                          {canReplace ? (
                            <DropdownMenuItem
                              className="min-h-11"
                              onSelect={() => {
                                requestConfirmation("replace", connection);
                              }}
                            >
                              {t("replace")}
                            </DropdownMenuItem>
                          ) : null}
                          <DropdownMenuItem
                            className="min-h-11"
                            variant="destructive"
                            onSelect={() => {
                              requestConfirmation("disconnect", connection);
                            }}
                          >
                            {t("disconnect")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <div data-testid="project-social-accounts-empty">
          <EmptyState
            description={t("emptyHint")}
            icon={Link2}
            title={t("empty")}
          />
        </div>
      )}

      {queueSlots && !readOnly ? (
        <ProjectSocialQueueSlots
          projectId={projectId}
          queueSlots={queueSlots}
        />
      ) : null}

      {pendingChoice ? (
        <SocialAccountChoiceDialog
          choices={pendingChoice.choices}
          provider={
            SOCIAL_PROVIDERS.find(({ id }) => id === pendingChoice.provider)
              ?.name ?? pendingChoice.provider
          }
          isConnecting={choosing}
          onChoose={(accountChoiceId) => {
            void handleChoose(accountChoiceId);
          }}
          onCancel={endChoice}
        />
      ) : null}

      <AlertDialog
        open={pendingConfirmation !== null}
        onOpenChange={(open) => {
          if (!open && !isBusy) setPendingConfirmation(null);
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = confirmationTriggerRef.current;
            // A loading trigger is aria-disabled, not natively disabled.
            (trigger?.isConnected &&
            !trigger.disabled &&
            trigger.getAttribute("aria-disabled") !== "true"
              ? trigger
              : headingRef.current
            )?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmationIsDisconnect
                ? t("disconnectDialog.title", { account: confirmationAccount })
                : t("replaceDialog.title", { account: confirmationAccount })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmationIsDisconnect
                ? t("disconnectDialog.description")
                : t("replaceDialog.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isBusy}>
              {t("cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={isBusy}
              loading={
                confirmationIsDisconnect && pendingAction === "disconnect"
              }
              onClick={handleConfirmation}
            >
              {confirmationIsDisconnect
                ? t("disconnectDialog.confirm")
                : t("replaceDialog.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
