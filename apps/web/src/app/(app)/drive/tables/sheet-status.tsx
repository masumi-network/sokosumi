"use client";
import { useFormatter, useTranslations } from "next-intl";
import type { selectionStats } from "./sheet-stats";

/** The quiet bar under the grid: what is selected, its numbers, and the save state. */
export function SheetStatus({
  selected,
  stats,
  shown,
  total,
  saving,
  online,
}: {
  selected: { rows: number; cols: number } | null;
  stats: ReturnType<typeof selectionStats>;
  shown: number;
  total: number;
  saving: boolean;
  online: boolean;
}) {
  const t = useTranslations("App.Tables.sheet");
  const format = useFormatter();
  const n = (value: number) =>
    format.number(value, { maximumFractionDigits: 2 });
  return (
    <div className="text-muted-foreground border-border flex h-7 shrink-0 items-center gap-3.5 border-t px-3.5 text-xs tabular-nums">
      <span role="status" className="min-w-0 truncate">
        {selected ? (
          <>
            <b className="text-foreground font-medium">{selected.rows}</b>{" "}
            {t("rowsWord", { count: selected.rows })} ×{" "}
            <b className="text-foreground font-medium">{selected.cols}</b>{" "}
            {t("colsWord", { count: selected.cols })}
            {stats && (
              <>
                {" · "}
                {t("sum", { value: n(stats.sum) })}
                {" · "}
                {t("average", { value: n(stats.average) })}
                {" · "}
                {t("count", { value: stats.count })}
              </>
            )}
          </>
        ) : (
          t("hint")
        )}
      </span>
      <span className="ms-auto shrink-0">
        {shown < total
          ? t("shownOf", { shown, total })
          : t("rowCount", { count: total })}
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        <i
          aria-hidden
          className={`size-1.5 rounded-full ${online ? (saving ? "bg-chart-3" : "bg-tertiary") : "bg-chart-2"}`}
        />
        {!online ? t("offline") : saving ? t("saving") : t("saved")}
      </span>
    </div>
  );
}
