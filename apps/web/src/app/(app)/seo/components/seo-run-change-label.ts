import type { useTranslations } from "next-intl";
import { seoRunActionChange } from "./seo-run-diff-model";

export function seoActionChangeLabel(
  workspace: Parameters<typeof seoRunActionChange>[0],
  id: string,
  t: ReturnType<typeof useTranslations<"App.Seo">>,
) {
  const change = seoRunActionChange(workspace, id);
  if (!change) return null;
  return [
    change.newCount
      ? t("runs.actionsNewLabel", { count: change.newCount })
      : null,
    change.solvedCount
      ? t("runs.actionsSolvedLabel", { count: change.solvedCount })
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
