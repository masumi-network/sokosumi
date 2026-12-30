"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SEO_GOOGLE_PROVIDERS } from "@/lib/seo/connection-provider";
import { SeoGoogleAccounts } from "./seo-google-accounts";
import type { SeoStatisticsProvider } from "./seo-statistics-model";
import {
  SeoStatisticsSource,
  seoSourceWithoutProperty,
} from "./seo-statistics-source";
import { SeoWebAnalyticsSources } from "./seo-web-analytics-sources";
import { useSeoStatistics } from "./use-seo-statistics";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/**
 * The Google accounts as one card, then the property of each connected
 * source. No source is chosen first: both are in view, and the one the reader
 * came for is marked.
 */
export function SeoStatisticsDialog({
  model,
  source,
  chooseSearchProperty = false,
  selectionContext,
  backLabel,
  onAnalyticsProperty,
  onClose = () => model.setDialog(null),
}: {
  model: SeoWorkspaceModel;
  source?: SeoStatisticsProvider;
  onClose?: () => void;
  chooseSearchProperty?: boolean;
  selectionContext?: string;
  /** Names the step below this one, where the dialog is a step of another form. */
  backLabel?: string;
  /** Hears the Google Analytics property the reader picks here, for a form that keeps its own choice. */
  onAnalyticsProperty?: (propertyId: string) => void;
}) {
  const t = useTranslations("App.Seo");
  const analytics = useSeoStatistics(model, "ga4");
  const forms = {
    search_console: useSeoStatistics(model, "search_console", selectionContext),
    ga4: {
      ...analytics,
      setPropertyId: (id: string) => {
        // Radix reports "" when the value it holds leaves its list.
        if (id) onAnalyticsProperty?.(id);
        return analytics.setPropertyId(id);
      },
    },
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !model.pending) onClose();
      }}
    >
      <DialogContent
        // No button takes the first focus: one Enter must not start a Google approval. A dialog
        // opened for one source focuses its section, so the next Tab reaches that source's control;
        // else the dialog itself. A control may still be loading here, so none is chosen.
        // The dialog takes the focus as a place to start from, not as a control: no ring round all of it.
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain outline-none"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const content = event.currentTarget as HTMLElement | null;
          (
            content?.querySelector<HTMLElement>("[data-focused]") ?? content
          )?.focus();
        }}
      >
        <DialogHeader className="text-start [&_[data-slot=dialog-title]]:pe-5">
          <DialogTitle>{t("statistics.title")}</DialogTitle>
          <DialogDescription>{t("statistics.description")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <SeoGoogleAccounts
            withoutData={SEO_GOOGLE_PROVIDERS.filter((provider) =>
              seoSourceWithoutProperty(forms[provider]),
            )}
          />
          {SEO_GOOGLE_PROVIDERS.map((provider) => (
            <SeoStatisticsSource
              key={provider}
              form={forms[provider]}
              focused={provider === source}
              chooseProperty={
                chooseSearchProperty && provider === "search_console"
              }
            />
          ))}
          <SeoWebAnalyticsSources data={model.data} />
        </div>
        <div className="text-muted-foreground space-y-1 text-sm">
          <p>{t("statistics.ownerOnly")}</p>
          {model.data.sharing === "organization" ? (
            <p>{t("statistics.shared")}</p>
          ) : null}
        </div>
        {backLabel ? (
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={model.pending}
              onClick={onClose}
            >
              {backLabel}
            </Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
