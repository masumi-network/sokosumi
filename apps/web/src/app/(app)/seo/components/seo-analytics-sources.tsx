"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import {
  ArrowLeftRight,
  Check,
  KeyRound,
  MoreHorizontal,
  TriangleAlert,
  Unplug,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useId, useRef, useState } from "react";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSession } from "@/lib/auth/auth.client";
import {
  SEO_CONNECTION_NAMES,
  SEO_GOOGLE_PROVIDERS,
  SEO_KEY_PROVIDERS,
  type SeoConnectionProvider,
  type SeoGoogleProvider,
  type SeoKeyProvider,
} from "@/lib/seo/connection-provider";
import { cn } from "@/lib/utils";
import { SeoConnectionButton } from "./seo-connection-button";
import { SeoKeyForm } from "./seo-key-form";
import {
  type SeoStatisticsForm,
  SeoStatisticsSource,
  seoSourceWithoutProperty,
} from "./seo-statistics-source";
import { SeoWebAnalyticsSite } from "./seo-web-analytics-site";
import { seoConnectionAccount, useSeoConnection } from "./use-seo-connection";

/**
 * Every source this audit can read, as equal rows. Each row has its own connect button and, once it is
 * connected, its own property or site and its own menu. The numbers stay apart: every provider counts
 * people in its own way.
 */
export function SeoAnalyticsSources({
  data,
  forms,
  focused,
  chooseSearchProperty = false,
}: {
  data: ProjectSeoWorkspace;
  forms: Record<SeoGoogleProvider, SeoStatisticsForm>;
  /** The reader opened the dialog for this source. */
  focused?: SeoGoogleProvider;
  chooseSearchProperty?: boolean;
}) {
  const t = useTranslations("App.Seo");
  const { data: session } = useSession();
  return (
    <div
      // A new viewer or workspace starts clean: no action of the last one stays busy.
      key={JSON.stringify([
        session?.user.id,
        session?.session.activeOrganizationId,
      ])}
      className="bg-background divide-y overflow-hidden rounded-lg border"
      data-testid="seo-analytics-sources"
    >
      {SEO_GOOGLE_PROVIDERS.map((provider) => (
        <SourceRow
          key={provider}
          provider={provider}
          measures={t(`statistics.measures.${provider}`)}
          disconnectBody={t("connections.disconnectBody")}
          switchable
          focused={provider === focused}
          withoutData={seoSourceWithoutProperty(forms[provider])}
        >
          {() => (
            <SeoStatisticsSource
              form={forms[provider]}
              chooseProperty={
                chooseSearchProperty && provider === "search_console"
              }
            />
          )}
        </SourceRow>
      ))}
      {SEO_KEY_PROVIDERS.map((provider: SeoKeyProvider) => (
        <SourceRow
          key={provider}
          provider={provider}
          measures={t(`webAnalytics.measures.${provider}`)}
          keyProvider={provider}
          disconnectBody={t("webAnalytics.disconnectBody")}
        >
          {(version) => (
            <SeoWebAnalyticsSite
              data={data}
              provider={provider}
              version={version}
            />
          )}
        </SourceRow>
      ))}
    </div>
  );
}

function SourceRow({
  provider,
  measures,
  keyProvider,
  disconnectBody,
  switchable = false,
  focused = false,
  withoutData = false,
  children,
}: {
  provider: SeoConnectionProvider;
  measures: string;
  /** Set for a source that a key connects: its form opens in the row. */
  keyProvider?: SeoKeyProvider;
  disconnectBody: string;
  /** The source has an account the reader can switch. */
  switchable?: boolean;
  focused?: boolean;
  /** The connected account has no property for these pages: no data can load from it. */
  withoutData?: boolean;
  /** What a connected source reads: its property or its site. */
  children: (connectionVersion: string | undefined) => ReactNode;
}) {
  const t = useTranslations("App.Seo");
  const id = useId();
  const model = useSeoConnection(provider);
  const [menu, setMenu] = useState(false);
  const [asking, setAsking] = useState(false);
  const [entering, setEntering] = useState(false);
  const row = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const confirmed = useRef(false);
  const name = SEO_CONNECTION_NAMES[provider];
  const connection = model.status.data;
  const connected = connection?.status === "connected";
  // An expired account or a refused key is still saved: the reader can remove it.
  const saved = connected || connection?.status === "needs_reconnect";
  const busy = model.busy !== null;
  const connecting = model.busy === "connect";
  const noData = connected && withoutData;
  // Only a status that was read says "not connected". A failed read or an approval in
  // progress has no state here: the row's control says what it is.
  const state = noData
    ? "connections.connectedNoData"
    : connected
      ? "connections.connectedShort"
      : connection?.status === "not_connected"
        ? "connections.notConnected"
        : null;
  const openForm = () => {
    model.clearError();
    setMenu(false);
    setEntering(true);
  };
  return (
    <section
      ref={row}
      aria-labelledby={id}
      data-focused={focused || undefined}
      aria-current={focused || undefined}
      tabIndex={-1}
      className={cn("px-4 py-3 outline-none", focused && "bg-quinary")}
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {/* A basis keeps room for the text, so the button wraps under it on a phone. */}
          <div className="min-w-0 flex-1 basis-40">
            <div className="flex items-center gap-1.5">
              <h3 id={id} className="text-sm font-medium">
                {name}
              </h3>
              {/* Only a connection has a mark: an empty one reads as a checkbox. */}
              {noData || connection?.status === "needs_reconnect" ? (
                <TriangleAlert
                  aria-hidden
                  className="text-status-warning size-4 shrink-0"
                />
              ) : connected ? (
                <span
                  aria-hidden
                  className="bg-semantic-success text-semantic-success-foreground flex size-4 shrink-0 items-center justify-center rounded-full"
                >
                  <Check className="size-2.5" strokeWidth={3} />
                </span>
              ) : null}
            </div>
            {/* The region stays mounted, so a state that changes is announced. */}
            <p role="status" className={noData ? "text-xs" : "sr-only"}>
              {state ? t(state) : null}
            </p>
            <p className="text-muted-foreground wrap-anywhere text-xs">
              {seoConnectionAccount(connection)?.email ?? measures}
            </p>
            {/* The reader has to know the key before the press. The form repeats it at the field. */}
            {keyProvider &&
            !entering &&
            !connected &&
            connection?.status !== "unavailable" ? (
              <p className="text-muted-foreground mt-0.5 text-xs">
                {t(`webAnalytics.key.${keyProvider}`)}
              </p>
            ) : null}
          </div>
          {/* A switch of a connected account waits in a window: the row offers to start again. */}
          {entering || (connected && !connecting) ? null : (
            <SeoConnectionButton
              provider={provider}
              connectLabel={t("connections.connectShort")}
              compact
              model={model}
              onConnect={keyProvider && openForm}
            />
          )}
          {saved && !connecting && !entering ? (
            <DropdownMenu
              open={menu && !busy}
              // A press during a change must not open the menu when the change ends.
              onOpenChange={(open) => setMenu(open && !busy)}
            >
              <DropdownMenuTrigger asChild>
                <Button
                  ref={trigger}
                  type="button"
                  variant="ghost"
                  size="sm"
                  loading={busy}
                  aria-label={t("connections.sourceOptions", {
                    provider: name,
                  })}
                  className="max-md:min-h-10 max-md:min-w-10"
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-56"
                // The form that opens takes the focus itself.
                onCloseAutoFocus={(event) => {
                  if (entering) event.preventDefault();
                }}
              >
                {keyProvider && connected ? (
                  <DropdownMenuItem onSelect={openForm}>
                    <KeyRound />
                    {t("webAnalytics.form.replace")}
                  </DropdownMenuItem>
                ) : null}
                {switchable && connected ? (
                  <DropdownMenuItem
                    onSelect={() => {
                      // The menu closes now: it must not open again when the switch ends.
                      setMenu(false);
                      void model.connect();
                    }}
                  >
                    <ArrowLeftRight />
                    {t("connections.changeAccount")}
                  </DropdownMenuItem>
                ) : null}
                {/* One press must not remove the connection: the reader confirms first. */}
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => setAsking(true)}
                >
                  <Unplug />
                  {t("connections.disconnectAccount")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
        {keyProvider && entering ? (
          <SeoKeyForm
            provider={keyProvider}
            model={model}
            onClose={() => {
              model.clearError();
              setEntering(false);
              // The form leaves with its focus: the row stays.
              row.current?.focus();
            }}
          />
        ) : model.error ? (
          <p role="alert" className="text-destructive text-sm">
            {model.error}
          </p>
        ) : null}
        {connected ? children(connection.connectionVersion) : null}
      </div>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // The menu leaves with the connection: the focus then goes to the row, which stays.
            (confirmed.current ? row : trigger).current?.focus();
            confirmed.current = false;
          }}
        >
          <AlertDialogHeader className="text-start">
            <AlertDialogTitle>
              {t("connections.disconnectTitle", { provider: name })}
            </AlertDialogTitle>
            <AlertDialogDescription>{disconnectBody}</AlertDialogDescription>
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
    </section>
  );
}
