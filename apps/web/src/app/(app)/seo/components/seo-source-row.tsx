"use client";

import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useId, useRef, useState } from "react";
import type { IconType } from "react-icons";
import {
  SiCloudflare,
  SiGoogleanalytics,
  SiGooglesearchconsole,
  SiPlausibleanalytics,
  SiUmami,
  SiVercel,
} from "react-icons/si";
import { DisclosureContent } from "@/components/disclosure";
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
import { Button, buttonVariants } from "@/components/ui/button";
import { Collapsible, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import {
  SEO_CONNECTION_NAMES,
  type SeoConnectionProvider,
  seoConnectionMessage,
} from "@/lib/seo/connection-provider";
import { cn } from "@/lib/utils";
import { type SeoConnection, seoConnectionStep } from "./use-seo-connection";

const SOURCE_ICONS: Record<SeoConnectionProvider, IconType> = {
  search_console: SiGooglesearchconsole,
  ga4: SiGoogleanalytics,
  plausible: SiPlausibleanalytics,
  umami: SiUmami,
  vercel_analytics: SiVercel,
  cloudflare_analytics: SiCloudflare,
};
const CAPTION_CLASS = "text-muted-foreground wrap-anywhere text-xs";

/** The one line under a source's name. */
export type SeoSourceCaption = {
  text: string;
  /** "ok": the source is read. "warning": the reader has something to do. */
  tone?: "ok" | "warning";
};

/**
 * One analytics source: its mark, its name, one line and one control. What a saved source reads and its
 * account actions fold under the row, so the closed list stays one line for each source.
 */
export function SeoSourceRow({
  provider,
  model,
  measures,
  caption,
  focused = false,
  open,
  onOpenChange,
  onConnect,
  form,
  actions,
  disconnectBody,
  children,
}: {
  provider: SeoConnectionProvider;
  model: SeoConnection;
  /** What the source counts, until it has something of its own to say. */
  measures: string;
  /** The line of a connected source. */
  caption: SeoSourceCaption;
  /** The reader opened the dialog for this source. */
  focused?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnect: () => void;
  /** Takes the place of the settings while the reader enters a key. */
  form?: (close: (then: () => void) => void) => ReactNode;
  /** The account actions of a connected source, before Disconnect. */
  actions?: ReactNode;
  disconnectBody: string;
  /** The settings of a connected source. */
  children: ReactNode;
}) {
  const t = useTranslations("App.Seo");
  const id = useId();
  const row = useRef<HTMLElement>(null);
  const name = SEO_CONNECTION_NAMES[provider];
  const Icon = SOURCE_ICONS[provider];
  const { data, isError } = model.status;
  const connected = data?.status === "connected";
  const step = seoConnectionStep(model, true);
  // An expired account or a refused key is still saved: the reader can remove it. A switch that runs
  // closes the fold at once, so the focus of its button moves to the restart.
  const saved =
    (connected || data?.status === "needs_reconnect") && !step.switching;
  const shown = Boolean(form) || (saved && open);
  const line: SeoSourceCaption =
    isError && !data
      ? { text: t("connections.loadFailed"), tone: "warning" }
      : data?.status === "unavailable"
        ? { text: t("connections.unavailable") }
        : step.note
          ? {
              // The name and the button beside it say the rest.
              text: t(
                `connections.${seoConnectionMessage(provider, `${step.note}Short`)}`,
              ),
              tone: data?.status === "needs_reconnect" ? "warning" : undefined,
            }
          : connected
            ? caption
            : { text: measures };
  // A line that asks for something is announced itself. Every other line leaves that to the state.
  const live =
    line.tone === "warning" ||
    Boolean(step.note) ||
    data?.status === "unavailable";
  const text = (
    <>
      {line.tone ? (
        <span
          aria-hidden
          className={cn(
            "mr-1.5 mb-px inline-block size-1.5 rounded-full align-middle",
            line.tone === "ok" ? "bg-semantic-success" : "bg-semantic-warning",
          )}
        />
      ) : null}
      {line.text}
    </>
  );
  return (
    <section
      ref={row}
      aria-labelledby={id}
      data-focused={focused || undefined}
      aria-current={focused || undefined}
      tabIndex={-1}
      className="outline-none"
    >
      <Collapsible open={shown} onOpenChange={onOpenChange}>
        <div
          className={cn(
            "relative flex items-center gap-3 p-3",
            saved && "hover:bg-accent",
          )}
        >
          <span
            aria-hidden
            className="bg-background flex size-9 shrink-0 items-center justify-center rounded-md border"
          >
            <Icon className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 id={id} className="text-sm font-medium">
              {saved ? (
                // The whole row is the target of its one toggle.
                <CollapsibleTrigger className="focus-visible:after:ring-ring cursor-pointer text-start outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset">
                  {name}
                </CollapsibleTrigger>
              ) : (
                name
              )}
            </h3>
            {/* The region stays mounted, so a state that changes is announced. */}
            <p role="status" className={live ? CAPTION_CLASS : "sr-only"}>
              {live
                ? text
                : connected
                  ? t("connections.connectedShort")
                  : data?.status === "not_connected"
                    ? t("connections.notConnected")
                    : null}
            </p>
            {live ? null : <p className={CAPTION_CLASS}>{text}</p>}
          </div>
          {form || (connected && !step.switching) ? null : (
            <SourceControl
              provider={provider}
              model={model}
              onConnect={onConnect}
            />
          )}
          {saved ? (
            <ChevronDown
              aria-hidden
              className={cn(
                "text-muted-foreground size-4 shrink-0 duration-200 ease-out motion-safe:transition-transform",
                shown && "rotate-180",
              )}
            />
          ) : null}
        </div>
        {/* The form shows its own error, at its field. */}
        {model.error && !form ? (
          <p role="alert" className="text-destructive px-3 pb-3 text-sm">
            {model.error}
          </p>
        ) : null}
        {form || saved ? (
          <DisclosureContent>
            <div className="space-y-4 px-3 pt-1 pb-4 sm:ps-15">
              {form ? (
                form((then) => {
                  // The form leaves with its focus: the row stays. A reader who went on keeps their place.
                  const active = document.activeElement;
                  const here =
                    !active ||
                    active === document.body ||
                    row.current?.contains(active);
                  then();
                  if (here) row.current?.focus();
                })
              ) : (
                <>
                  {connected ? children : null}
                  <div className="-mx-3 flex flex-wrap">
                    {connected ? actions : null}
                    <DisconnectButton
                      name={name}
                      body={disconnectBody}
                      model={model}
                      onConfirmed={() => row.current?.focus()}
                    />
                  </div>
                </>
              )}
            </div>
          </DisclosureContent>
        ) : null}
      </Collapsible>
    </section>
  );
}

/** One quiet action of a saved source. */
export function SeoSourceAction({
  className,
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={cn("text-muted-foreground max-md:min-h-10", className)}
      {...props}
    />
  );
}

/** The one next step of a source that is not connected. Its short text names the source in its label. */
function SourceControl({
  provider,
  model,
  onConnect,
}: {
  provider: SeoConnectionProvider;
  model: SeoConnection;
  onConnect: () => void;
}) {
  const t = useTranslations("App.Seo.connections");
  const seo = useTranslations("App.Seo");
  const button = useRef<HTMLButtonElement>(null);
  const { status, busy, waiting } = model;
  const { switching, action } = seoConnectionStep(model, true);
  const name = SEO_CONNECTION_NAMES[provider];
  // The restart replaces the button that started the switch. Focus that the reader moved stays there.
  useFocusWhen(
    () =>
      !document.activeElement || document.activeElement === document.body
        ? button.current
        : null,
    switching,
  );
  if (status.isPending)
    return (
      <div role="status">
        <p className="sr-only">
          {t(seoConnectionMessage(provider, "checking"))}
        </p>
        <Skeleton className="h-8 w-20" />
      </div>
    );
  if (status.data?.status === "unavailable") return null;
  const failed = status.isError && !status.data;
  const label = failed
    ? { text: seo("retry"), name: `${seo("retry")}: ${name}` }
    : action === "restart"
      ? { text: t("restartShort"), name: `${t("restartShort")}: ${name}` }
      : {
          text: t(`${action}Short`),
          name: t(action, { provider: name }),
        };
  return (
    // One button for every step: when one step ends in the next, the focus stays on it.
    <Button
      ref={button}
      type="button"
      variant="outline"
      size="sm"
      className="relative shrink-0 max-md:min-h-10"
      aria-label={label.name}
      // The page cannot see whether its Google window is still open: a press then starts over.
      loading={
        failed
          ? status.isFetching
          : busy === "resume" || (busy === "connect" && !waiting)
      }
      disabled={busy === "disconnect"}
      onClick={() => {
        if (failed) void status.refetch();
        else if (action === "resume") void model.resume();
        else onConnect();
      }}
    >
      {label.text}
    </Button>
  );
}

/** One press must not remove the connection: the reader confirms first. */
function DisconnectButton({
  name,
  body,
  model,
  onConfirmed,
}: {
  name: string;
  body: string;
  model: SeoConnection;
  /** The button leaves with the connection: the focus needs another place. */
  onConfirmed: () => void;
}) {
  const t = useTranslations("App.Seo");
  const [asking, setAsking] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const confirmed = useRef(false);
  return (
    <>
      <SeoSourceAction
        ref={trigger}
        loading={model.busy === "disconnect"}
        disabled={model.busy !== null && model.busy !== "disconnect"}
        onClick={() => setAsking(true)}
      >
        {t("connections.disconnectAccount")}
      </SeoSourceAction>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (confirmed.current) onConfirmed();
            else trigger.current?.focus();
            confirmed.current = false;
          }}
        >
          <AlertDialogHeader className="text-start">
            <AlertDialogTitle>
              {t("connections.disconnectTitle", { provider: name })}
            </AlertDialogTitle>
            <AlertDialogDescription>{body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={() => {
                confirmed.current = true;
                void model.disconnect();
              }}
            >
              {t("connections.disconnect", { provider: name })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
