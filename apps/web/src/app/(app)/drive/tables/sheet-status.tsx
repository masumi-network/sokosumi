"use client";
import { useFormatter, useTranslations } from "next-intl";
import type { selectionStats } from "./sheet-stats";

/** The quiet bar under the grid: what is selected, its numbers, and the save state. */
export function SheetStatus({
  selected,
  stats,
  total,
  saving,
}: {
  selected: { rows: number; cols: number } | null;
  stats: ReturnType<typeof selectionStats>;
  total: number;
  saving: boolean;
}) {
  const t = useTranslations("App.Tables.sheet");
  const format = useFormatter();
  const n = (value: number) =>
    format.number(value, { maximumFractionDigits: 2 });
  return (
    <div
      role="status"
      className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-3 text-xs tabular-nums"
    >
      {selected && (
        <span>
          {t("selection", { rows: selected.rows, cols: selected.cols })}
        </span>
      )}
      {stats && (
        <>
          <span>{t("sum", { value: n(stats.sum) })}</span>
          <span>{t("average", { value: n(stats.average) })}</span>
          <span>{t("min", { value: n(stats.min) })}</span>
          <span>{t("max", { value: n(stats.max) })}</span>
        </>
      )}
      <span>{t("rowCount", { count: total })}</span>
      <span>{saving ? t("saving") : t("saved")}</span>
    </div>
  );
}
