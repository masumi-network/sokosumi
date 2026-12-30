"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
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
import { buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useSession } from "@/lib/auth/auth.client";
import {
  SEO_CONNECTION_NAMES,
  SEO_KEY_PROVIDERS,
  type SeoKeyProvider,
} from "@/lib/seo/connection-provider";
import { SeoConnectionButton } from "./seo-connection-button";
import { SeoWebAnalyticsSite } from "./seo-web-analytics-site";
import { useSeoConnection } from "./use-seo-connection";

/**
 * The analytics sources that a key connects. The reader ticks one or several;
 * each ticked source opens its own connection, then its own site. Their numbers
 * stay apart: every provider counts people in its own way.
 */
export function SeoWebAnalyticsSources({
  data,
}: {
  data: ProjectSeoWorkspace;
}) {
  const t = useTranslations("App.Seo.webAnalytics");
  const { data: session } = useSession();
  const viewer = [session?.user.id, session?.session.activeOrganizationId];
  const helpId = useId();
  return (
    <fieldset
      aria-describedby={helpId}
      className="min-w-0"
      data-testid="seo-web-analytics-sources"
    >
      <legend className="text-sm font-medium">{t("title")}</legend>
      <p id={helpId} className="text-muted-foreground mt-1 mb-2 text-sm">
        {t("help")}
      </p>
      <div className="bg-background divide-y rounded-lg border">
        {SEO_KEY_PROVIDERS.map((provider) => (
          // A new viewer or workspace starts clean: no choice or action of the last one stays.
          <SourceRow
            key={JSON.stringify([...viewer, provider])}
            provider={provider}
            data={data}
          />
        ))}
      </div>
    </fieldset>
  );
}

function SourceRow({
  provider,
  data,
}: {
  provider: SeoKeyProvider;
  data: ProjectSeoWorkspace;
}) {
  const t = useTranslations("App.Seo");
  const id = useId();
  const model = useSeoConnection(provider);
  const box = useRef<HTMLButtonElement>(null);
  // The reader's own tick, until the saved state of the connection says more.
  const [ticked, setTicked] = useState<boolean | null>(null);
  const [asking, setAsking] = useState(false);
  const name = SEO_CONNECTION_NAMES[provider];
  const connection = model.status.data;
  const connected = connection?.status === "connected";
  const saved = connected || connection?.status === "needs_reconnect";
  const chosen =
    saved ||
    model.busy === "connect" ||
    (ticked ?? connection?.status === "pending");
  return (
    <div className="px-3 py-2.5">
      <div className="flex items-start gap-3">
        <Checkbox
          ref={box}
          id={id}
          checked={chosen}
          disabled={model.busy === "disconnect"}
          aria-describedby={`${id}-measures`}
          onCheckedChange={(next) => {
            // One press must not remove a saved key: the reader confirms first.
            if (next !== true && saved) setAsking(true);
            else setTicked(next === true);
          }}
        />
        <div className="min-w-0 flex-1">
          <Label htmlFor={id} className="font-normal">
            {name}
          </Label>
          <p
            id={`${id}-measures`}
            className="text-muted-foreground mt-1 text-xs"
          >
            {t(`webAnalytics.measures.${provider}`)}
          </p>
        </div>
      </div>
      {chosen ? (
        <div className="mt-3 space-y-2 ps-7.5">
          {connected ? (
            <SeoWebAnalyticsSite
              data={data}
              provider={provider}
              version={connection.connectionVersion}
            />
          ) : (
            <>
              <p className="text-muted-foreground text-sm">
                {t(`webAnalytics.key.${provider}`)}
              </p>
              <SeoConnectionButton provider={provider} model={model} />
            </>
          )}
        </div>
      ) : null}
      {model.error ? (
        <p role="alert" className="text-destructive mt-2 ps-7.5 text-sm">
          {model.error}
        </p>
      ) : null}
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            box.current?.focus();
          }}
        >
          <AlertDialogHeader className="text-start">
            <AlertDialogTitle>
              {t("connections.disconnectTitle", { provider: name })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("webAnalytics.disconnectBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={() => {
                setTicked(false);
                void model.disconnect();
              }}
            >
              {t("connections.disconnect", { provider: name })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
