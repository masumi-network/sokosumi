"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { useSession } from "@/lib/auth/auth.client";
import {
  SEO_GOOGLE_PROVIDERS,
  SEO_KEY_PROVIDERS,
  type SeoGoogleProvider,
  type SeoKeyProvider,
} from "@/lib/seo/connection-provider";
import { SeoKeyForm } from "./seo-key-form";
import { SeoSourceAction, SeoSourceRow } from "./seo-source-row";
import {
  type SeoStatisticsForm,
  SeoStatisticsSource,
  seoStatisticsCaption,
} from "./seo-statistics-source";
import {
  SeoWebAnalyticsSite,
  seoWebAnalyticsCaption,
} from "./seo-web-analytics-site";
import { seoConnectionAccount, useSeoConnection } from "./use-seo-connection";
import { useSeoWebAnalytics } from "./use-seo-web-analytics";

/**
 * Every source this audit can read, as equal rows. Each one connects on its own and keeps its settings
 * folded. The numbers stay apart: every provider counts people in its own way.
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
        <GoogleRow
          key={provider}
          provider={provider}
          form={forms[provider]}
          focused={provider === focused}
          chooseProperty={chooseSearchProperty && provider === "search_console"}
        />
      ))}
      {SEO_KEY_PROVIDERS.map((provider: SeoKeyProvider) => (
        <KeyRow key={provider} provider={provider} data={data} />
      ))}
    </div>
  );
}

/** A source that a Google account connects. */
function GoogleRow({
  provider,
  form,
  focused,
  chooseProperty,
}: {
  provider: SeoGoogleProvider;
  form: SeoStatisticsForm;
  focused: boolean;
  chooseProperty: boolean;
}) {
  const t = useTranslations("App.Seo");
  const [open, setOpen] = useState(focused || chooseProperty);
  const model = useSeoConnection(provider, () => setOpen(true));
  const email = seoConnectionAccount(model.status.data)?.email;
  const measures = t(`statistics.measures.${provider}`);
  return (
    <SeoSourceRow
      provider={provider}
      model={model}
      measures={measures}
      caption={
        seoStatisticsCaption(form, chooseProperty, t) ?? {
          text: email ?? measures,
        }
      }
      focused={focused}
      open={open}
      onOpenChange={setOpen}
      onConnect={() => void model.connect()}
      actions={
        <SeoSourceAction
          disabled={model.busy !== null}
          onClick={() => void model.connect()}
        >
          {t("connections.changeAccount")}
        </SeoSourceAction>
      }
      disconnectBody={t("connections.disconnectBody")}
    >
      <SeoStatisticsSource form={form} chooseProperty={chooseProperty} />
      {email ? (
        <p className="text-muted-foreground wrap-anywhere text-sm">{email}</p>
      ) : null}
    </SeoSourceRow>
  );
}

/** A source that a key connects: its form opens in the row. */
function KeyRow({
  provider,
  data,
}: {
  provider: SeoKeyProvider;
  data: ProjectSeoWorkspace;
}) {
  const t = useTranslations("App.Seo");
  const [open, setOpen] = useState(false);
  const [entering, setEntering] = useState(false);
  const model = useSeoConnection(provider);
  const connection = model.status.data;
  const connected = connection?.status === "connected";
  const analytics = useSeoWebAnalytics(data, provider, {
    connected,
    version: connection?.connectionVersion,
  });
  const measures = t(`webAnalytics.measures.${provider}`);
  const enterKey = () => {
    model.clearError();
    setEntering(true);
  };
  return (
    <SeoSourceRow
      provider={provider}
      model={model}
      measures={measures}
      caption={seoWebAnalyticsCaption(analytics, t) ?? { text: measures }}
      open={open}
      onOpenChange={(next) => {
        // A key that is being checked stays in its field, so the reader can correct it.
        if (entering && model.busy === "save") return;
        // The form is a part of the fold: closing one closes both, and its error.
        if (entering) model.clearError();
        setEntering(false);
        setOpen(next);
      }}
      onConnect={enterKey}
      form={
        entering
          ? (close) => (
              <SeoKeyForm
                provider={provider}
                model={model}
                replace={connected}
                onClose={(saved) =>
                  close(() => {
                    model.clearError();
                    setEntering(false);
                    // A new key still needs its site.
                    if (saved) setOpen(true);
                  })
                }
              />
            )
          : undefined
      }
      actions={
        <SeoSourceAction disabled={model.busy !== null} onClick={enterKey}>
          {t("webAnalytics.form.replace")}
        </SeoSourceAction>
      }
      disconnectBody={t("webAnalytics.disconnectBody")}
    >
      <SeoWebAnalyticsSite provider={provider} analytics={analytics} />
    </SeoSourceRow>
  );
}
