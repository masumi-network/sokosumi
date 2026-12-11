"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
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
  // Keyed by analysis: fix checks run side by side, and each one's result has its own toast.
  const [pending, setPending] = useState<
    readonly { receipt: SeoFixCheckReceipt; viewer: string }[]
  >([]);
  const delivered = useRef(new Set<string>());

  // biome-ignore lint/correctness/useExhaustiveDependencies: dismissing Sonner toasts is an external-store side effect that cannot run in render or a user handler (viewer changes and unmounts arrive externally), and keying useSeoWorkspace would remount the workspace on late session hydration; viewer intentionally runs cleanup to dismiss the previous viewer's delivered toasts
  useEffect(() => {
    const shown = delivered.current;
    return () => {
      for (const id of shown) toast.dismiss(id);
      shown.clear();
    };
  }, [viewer]);

  useEffect(() => {
    if (!pending.length) return;
    const settled = new Set<string>();
    for (const entry of pending) {
      const { receipt } = entry;
      const id = receipt.analysis.id;
      if (entry.viewer !== viewer) {
        settled.add(id);
        continue;
      }
      if (!data) continue;
      const outcome = seoFixCheckOutcome(receipt, data);
      if (outcome === "waiting") continue;
      settled.add(id);
      if (outcome === "gone") continue;
      delivered.current.add(id);
      if (outcome === "fixed")
        toast.success(
          t("fixCheck.confirmed", { title: receipt.action.title }),
          { id },
        );
      if (outcome === "failing")
        toast.info(
          t("fixCheck.stillFailing", { title: receipt.action.title }),
          { id },
        );
      if (outcome === "completed") toast.info(t("fixCheck.completed"), { id });
    }
    if (settled.size)
      setPending((current) =>
        current.filter((entry) => !settled.has(entry.receipt.analysis.id)),
      );
  }, [data, pending, t, viewer]);

  return (receipt: SeoFixCheckReceipt) =>
    setPending((current) => [
      ...current.filter(
        (entry) => entry.receipt.analysis.id !== receipt.analysis.id,
      ),
      { receipt, viewer },
    ]);
}
