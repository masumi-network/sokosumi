"use client";

import { useTranslations } from "next-intl";
import { useQueryState } from "nuqs";
import { Suspense } from "react";

import CancelCard from "@/components/billing/credits-cancel-card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";

export function CreditsCancelModal() {
  return (
    <Suspense>
      <CreditsCancelModalInner />
    </Suspense>
  );
}

function CreditsCancelModalInner() {
  const t = useTranslations("App.Credits.Cancel");
  const [cancel, setCancel] = useQueryState("cancel");

  const handleOpenChange = (open: boolean) => {
    if (!open) {
      setCancel(null);
    }
  };

  return (
    <Dialog open={!!cancel} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-none w-svw max-w-xl! border-none bg-transparent p-0 focus:ring-0 focus:outline-none md:w-[80vw] [&>button]:hidden">
        <DialogTitle className="sr-only">{t("title")}</DialogTitle>
        <DialogDescription className="sr-only">
          {t("description")}
        </DialogDescription>
        <ScrollArea className="max-h-dvh md:max-h-[90dvh]">
          <CancelCard className="bg-background flex min-h-dvh w-svw flex-col rounded-none p-2 md:min-h-auto md:w-auto md:rounded-xl md:p-4" />
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
