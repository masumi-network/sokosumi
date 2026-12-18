import { Check, type LucideIcon, Minus, TriangleAlert, X } from "lucide-react";
import type { ReactNode } from "react";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import type {
  SeoDeviceVerdict,
  SeoSpeedVerdict,
  SeoVital,
  SeoVitalStatus,
} from "./seo-speed-model";

// Green and yellow are fills under a dark glyph. The glyph's shape and the word beside it carry the status.
const MARKS: Record<SeoVitalStatus, { icon: LucideIcon; disc: string }> = {
  good: {
    icon: Check,
    disc: "bg-semantic-success text-semantic-success-foreground",
  },
  needs_improvement: {
    icon: TriangleAlert,
    disc: "bg-semantic-warning text-semantic-warning-foreground",
  },
  poor: {
    icon: X,
    disc: "bg-semantic-destructive-solid text-semantic-destructive-foreground",
  },
  too_little_data: { icon: Minus, disc: "bg-quinary text-muted-foreground" },
};

/** A speed status: a glyph in a disc and the status in words. The words default to the status name. */
export function SeoSpeedMark({
  status,
  children,
  announceStatus = true,
}: {
  status: SeoVitalStatus;
  children?: ReactNode;
  /** Prepends the English status name for a screen reader; turn off when localized children already state it. */
  announceStatus?: boolean;
}) {
  const t = useSeoResultTranslations("App.Seo.pageSpeed");
  const { icon: Icon, disc } = MARKS[status];
  return (
    <span className="inline-flex items-start gap-1.5">
      {/* One line box tall and sized in em: the disc centres on the first line and scales with the text beside it. */}
      <span aria-hidden className="flex h-lh shrink-0 items-center">
        <span
          className={cn(
            "flex size-[1.15em] items-center justify-center rounded-full",
            disc,
          )}
        >
          <Icon aria-hidden className="size-[0.8em]" />
        </span>
      </span>
      {/* The icon shows the severity; a screen reader gets it as text before the verdict. */}
      <span className="min-w-0">
        {children ? (
          <>
            {announceStatus ? (
              <span className="sr-only">{t(`status.${status}`)}: </span>
            ) : null}
            <span>{children}</span>
          </>
        ) : (
          t(`status.${status}`)
        )}
      </span>
    </span>
  );
}

/** A verdict in words; one over a limit names the Core Web Vitals that are over it. A pass is one word: the
 * measured value beside it says how fast. */
export function seoSpeedVerdictText(
  t: ReturnType<typeof useSeoResultTranslations<"App.Seo">>,
  {
    verdict,
    over,
    passOn,
  }: {
    verdict: SeoSpeedVerdict;
    over: SeoVital[];
    passOn?: SeoDeviceVerdict["device"][] | null;
  },
) {
  if (verdict === "pass" && passOn) {
    return t("pageSpeed.verdict.passOn", {
      devices: passOn
        .map((device) => t(`breakdown.devices.${device}`).toLowerCase())
        .join(", "),
    });
  }
  return verdict === "over"
    ? t("pageSpeed.verdict.over", {
        metrics: over
          .map((metric) => t(`pageSpeed.metricShort.${metric}`))
          .join(", "),
      })
    : t(`pageSpeed.verdict.${verdict}`);
}
