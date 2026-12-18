"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { seoPageChangeBody } from "./seo-page-change-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

export function useSeoPageChange(model: SeoWorkspaceModel) {
  const t = useTranslations("App.Seo");
  const [workspace] = useState(() => model.data);
  const [timeZone] = useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const [error, setError] = useState<string | null>(null);
  function clearError() {
    setError(null);
  }
  async function submit(form: FormData): Promise<boolean> {
    setError(null);
    try {
      const body = seoPageChangeBody(form, workspace);
      await model.execute(
        {
          kind: "record_page_change",
          body: {
            ...body,
            idempotencyKey: model.operationKey(
              `page-change:${JSON.stringify(body)}`,
            ),
          },
        },
        t("pageChange.recorded"),
      );
      return true;
    } catch {
      const message = t("pageChange.invalid");
      setError(message);
      toast.error(message);
      return false;
    }
  }
  return { workspace, timeZone, error, clearError, submit };
}
