"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  type SeoFixCheckReceipt,
  seoFixCheckOutcome,
} from "../../app/(app)/seo/components/seo-action-check-model";

export function useSeoFixCheckResults(
  data: ProjectSeoWorkspace | undefined,
  viewer: string,
) {
  const t = useTranslations("App.Seo");
  const [pending, setPending] = useState<{
    receipt: SeoFixCheckReceipt;
    viewer: string;
  } | null>(null);

  useEffect(() => {
    if (!pending) return;
    if (pending.viewer !== viewer) {
      setPending(null);
      return;
    }
    if (!data) return;
    const { receipt } = pending;
    const outcome = seoFixCheckOutcome(receipt, data);
    if (outcome === "waiting") return;
    const id = receipt.analysis.id;
    if (outcome === "fixed")
      toast.success(t("fixCheck.confirmed", { title: receipt.action.title }), {
        id,
      });
    if (outcome === "failing")
      toast.info(t("fixCheck.stillFailing", { title: receipt.action.title }), {
        id,
      });
    if (outcome === "completed") toast.info(t("fixCheck.completed"), { id });
    setPending(null);
  }, [data, pending, t, viewer]);

  return (receipt: SeoFixCheckReceipt) => setPending({ receipt, viewer });
}
