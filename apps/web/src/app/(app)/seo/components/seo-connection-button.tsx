"use client";

import { Plug, RotateCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import { useSeoConnectionErrorReport } from "@/hooks/effects/use-seo-connection-error-report";
import { useSession } from "@/lib/auth/auth.client";
import { SeoConnectedAccount } from "./seo-connected-account";
import { SEO_WRAP_CLASS } from "./seo-shared";
import {
  type SeoConnection,
  type SeoConnectionAction,
  type SeoConnectionProvider,
  useSeoConnection,
} from "./use-seo-connection";

/** One control under the other, each at its own width, in every state. */
const STACK_CLASS = "flex max-w-full min-w-0 flex-col items-start gap-2";

type ConnectionButtonProps = {
  provider: SeoConnectionProvider;
  /** Runs after approval. */
  onConnected?: () => void;
  /** The view's one primary action passes "primary"; every other use stays outlined. */
  variant?: "primary" | "outline";
  /** The first connection's button text, where one step covers more than this provider. */
  connectLabel?: string;
  /**
   * The view shows a failed action itself, in a place that does not move the
   * layout. The control then adds no line of its own. Pass a stable function.
   */
  onError?: (message: string | null) => void;
  /** The source's name is already in view: labels leave it out. */
  compact?: boolean;
  /**
   * The connection of a view that also changes this source (the account card's menu). One
   * model means one approval at a time: a busy switch disables this button too. That view
   * shows the errors and runs its own follow-up: `onConnected` does not apply.
   */
  model?: SeoConnection;
};

export function SeoConnectionButton({
  provider,
  onConnected,
  variant = "outline",
  connectLabel,
  onError,
  compact,
  model,
}: ConnectionButtonProps) {
  const { data: session } = useSession();
  const identity = JSON.stringify([
    session?.user.id,
    session?.session.activeOrganizationId,
    provider,
  ]);
  return (
    <SeoConnectionControl
      key={identity}
      provider={provider}
      onConnected={onConnected}
      variant={variant}
      connectLabel={connectLabel}
      onError={onError}
      compact={compact}
      model={model}
    />
  );
}

function SeoConnectionControl({
  provider,
  onConnected,
  variant,
  connectLabel,
  onError,
  compact,
  model: shared,
}: ConnectionButtonProps) {
  const t = useTranslations("App.Seo");
  const own = useSeoConnection(provider, onConnected);
  const model = shared ?? own;
  const { data } = model.status;
  const { error } = model;
  const connectRef = useRef<HTMLButtonElement>(null);
  // The view shows an error next to a button that can try again. A control
  // without that button, and a control that left the view, report none.
  const reported = data?.status === "unavailable" ? null : error;
  useSeoConnectionErrorReport(onError, reported);
  // The view that takes the error shows it; here it would add a line and move the layout.
  // A shared model belongs to a view that shows its errors already.
  const ownError = onError || shared ? null : error;
  const name = t(`statistics.${provider}`);
  // Only the pressed button loads; the others wait.
  const state = (action: SeoConnectionAction) => ({
    loading: model.busy === action,
    disabled: model.busy !== null && model.busy !== action,
  });
  // A switch of the connected account that waits shows the restart below, not the account.
  // In a view that owns the account (a shared model), the restart stays for the whole run.
  const switching =
    data?.status === "connected" &&
    (model.waiting ||
      model.replacing ||
      (shared !== undefined && model.busy === "connect"));
  // The restart replaces the account chip, which had focus. Focus that left with the chip
  // goes to the restart; focus that the user moved elsewhere stays there.
  useFocusWhen(
    () =>
      !document.activeElement || document.activeElement === document.body
        ? connectRef.current
        : null,
    switching,
  );
  // The state is not known yet, so no button can have the right label. A screen reader hears the wait.
  if (model.status.isPending)
    return (
      <div role="status" className={STACK_CLASS}>
        <p className="sr-only">{t("connections.checking")}</p>
        <Skeleton className="h-8 w-44" />
      </div>
    );
  // A later read that fails keeps the state that the last good read gave.
  if (model.status.isError && !data)
    return (
      <div className={STACK_CLASS}>
        <p role="alert" className="text-muted-foreground text-sm">
          {t("connections.loadFailed")}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          loading={model.status.isFetching}
          onClick={() => {
            void model.status.refetch();
          }}
        >
          <RotateCw />
          {t("retry")}
        </Button>
      </div>
    );
  if (data?.status === "unavailable")
    return (
      <p role="status" className="text-muted-foreground text-sm">
        {t("connections.unavailable")}
      </p>
    );
  if (data?.status === "connected" && !switching)
    return (
      <div className={STACK_CLASS}>
        <SeoConnectedAccount name={name} model={model} />
        {/* The note region of the restart, empty here: a switch fills it, and a screen
            reader announces a change, not a region that appears. */}
        <p
          key="note"
          role="status"
          className="text-muted-foreground text-sm empty:sr-only"
        />
        {ownError ? (
          <p role="alert" className="text-destructive text-sm">
            {ownError}
          </p>
        ) : null}
      </div>
    );
  // Approval runs in a Google window, waits for a retry, or replaces the account.
  // The button then starts over.
  const restart = data?.status === "pending" || model.waiting || switching;
  // One note at a time: the window that waits says more than the saved state.
  const note = model.waiting
    ? "connections.waiting"
    : data?.status === "pending"
      ? data.canResume && data.pendingConnectionId
        ? "connections.pending"
        : "connections.pendingRestart"
      : data?.status === "needs_reconnect"
        ? "connections.needsReconnect"
        : null;
  return (
    <div className={STACK_CLASS}>
      {data?.canResume && data.pendingConnectionId ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={SEO_WRAP_CLASS}
          {...state("resume")}
          onClick={() => {
            void model.resume();
          }}
        >
          <RotateCw />
          {t("connections.resume", { provider: name })}
        </Button>
      ) : null}
      <Button
        ref={connectRef}
        type="button"
        variant={variant}
        size="sm"
        className={SEO_WRAP_CLASS}
        {...state("connect")}
        // The page cannot see whether its Google window is still open: a new connection
        // closes that window and opens a new one, so a closed window never blocks the user.
        loading={model.busy === "connect" && !model.waiting}
        onClick={() => {
          void model.connect();
        }}
        // The short text is not unique in a list of sources: the name says which one.
        aria-label={
          compact && !restart && data?.status !== "needs_reconnect"
            ? t("connections.connect", { provider: name })
            : undefined
        }
      >
        <Plug />
        {restart
          ? t("connections.restart", { provider: name })
          : data?.status === "needs_reconnect"
            ? t("connections.reconnect", { provider: name })
            : (connectLabel ?? t("connections.connect", { provider: name }))}
      </Button>
      {/* Mounted while empty: a screen reader announces a change, not a region that appears. */}
      <p
        key="note"
        role="status"
        className="text-muted-foreground text-sm empty:sr-only"
      >
        {note ? t(note, { provider: name }) : null}
      </p>
      {ownError ? (
        <p role="alert" className="text-destructive text-sm">
          {ownError}
        </p>
      ) : null}
    </div>
  );
}
