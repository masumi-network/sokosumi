"use client";
import { useTranslations } from "next-intl";
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

/** Starts a crawl of the next pages after the person confirms its price. Core decides where it goes on from. */
export function SeoCrawlNextButton({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo.siteCrawl.next");
  // One key per confirmation: a second click of the same dialog replays the first request. The crawl it goes on
  // from is the one the dialog opened for, even if a refresh offers another.
  const [confirming, setConfirming] = useState<{
    key: string;
    continues: string;
  } | null>(null);
  const continues = model.data.availableActions.continueCrawlFrom;
  if (!continues) return null;
  return (
    <AlertDialog
      open={confirming !== null}
      onOpenChange={(open) => {
        if (!open && model.pending) return;
        setConfirming(open ? { key: crypto.randomUUID(), continues } : null);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          // While other dates load, the offer on screen is the old read's: those dates may hide the crawl it buys.
          disabled={model.pending || model.updating}
        >
          {t("button")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader className="text-start">
          <AlertDialogTitle>{t("title")}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              <p>{t("body")}</p>
              <p className="text-foreground font-medium">{t("price")}</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={model.pending}>
            {t("cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            // A dialog opened before other dates began to load still holds the old read's offer.
            loading={model.pending}
            disabled={model.updating}
            onClick={async (event) => {
              event.preventDefault();
              if (!confirming) return;
              await model.execute(
                {
                  kind: "continue_crawl",
                  continues: confirming.continues,
                  idempotencyKey: confirming.key,
                },
                t("started"),
              );
              setConfirming(null);
            }}
          >
            {t("confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
