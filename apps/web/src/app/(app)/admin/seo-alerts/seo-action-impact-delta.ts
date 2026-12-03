import type { AdminSeoActionImpact } from "@sokosumi/core-client";
import {
  type SeoActionImpactRow,
  seoActionImpactModel,
} from "@/app/seo/components/seo-action-impact-model";

type Impact =
  AdminSeoActionImpact["items"][number]["actions"][number]["impact"];

/** One metric's change: a percent when counts are high enough, else the plain difference, else nothing. */
export type ImpactDelta =
  | { kind: "percent"; value: number }
  | { kind: "difference"; value: number }
  | null;

function delta(row: SeoActionImpactRow): ImpactDelta {
  if (row.percent !== null) return { kind: "percent", value: row.percent };
  if (row.before === null || row.after === null) return null;
  return { kind: "difference", value: row.after - row.before };
}

/** The change of clicks, impressions and average position after a done action. */
export function seoActionImpactDeltas(
  impact: Impact,
): Record<SeoActionImpactRow["metric"], ImpactDelta> {
  const rows = seoActionImpactModel(impact).rows;
  const of = (metric: SeoActionImpactRow["metric"]) => {
    const row = rows.find((item) => item.metric === metric);
    return row ? delta(row) : null;
  };
  return {
    clicks: of("clicks"),
    impressions: of("impressions"),
    position: of("position"),
  };
}
