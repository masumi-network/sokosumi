"use client";

import type { CmoCreditUsage, CmoOverview } from "@sokosumi/core-client";
import { AGENT_NAME } from "../../lib/agent";
import { type StartTopUp, TopUpButton } from "../top-up";

/** Whole credits for UI display; tiny non-zero spend reads "< 1" instead of "0". */
export function formatCredits(value: number): string {
  if (value <= 0) return "0";
  if (value < 1) return "< 1";
  return Math.round(value).toLocaleString("en");
}

function plural(count: number, singular: string, pluralWord = `${singular}s`) {
  return `${count.toLocaleString("en")} ${count === 1 ? singular : pluralWord}`;
}

/** Plain summary of what Cuso made during the usage window, or null when only turns ran. */
export function creditUsageItems(usage: CmoCreditUsage): string | null {
  const parts: string[] = [];
  if (usage.picturesCount > 0) {
    parts.push(plural(usage.picturesCount, "picture"));
  }
  if (usage.shortVideosCount > 0) {
    parts.push(plural(usage.shortVideosCount, "short video"));
  }
  if (usage.talkingVideosCount > 0) {
    parts.push(plural(usage.talkingVideosCount, "talking video"));
  }
  if (usage.seoCount > 0) {
    parts.push(plural(usage.seoCount, "SEO audit"));
  }
  return parts.length > 0 ? parts.join(", ") : null;
}

/**
 * Shared spend summary for Chat's month card and Results' "This month" card
 * so every screen states the same credit figure (DESIGN.md: one number per fact).
 */
export function monthSpendSummary(
  usage: CmoCreditUsage | undefined,
): { headline: string; detail: string | null } | null {
  if (!usage || usage.usedCredits <= 0) return null;
  const used = formatCredits(usage.usedCredits);
  const headline =
    usage.period === "billing_period" && usage.allowanceCredits !== null
      ? usage.usedCredits > usage.allowanceCredits
        ? `${used} credits used this month (${formatCredits(usage.allowanceCredits)}/mo plan)`
        : `${used} of ${formatCredits(usage.allowanceCredits)} credits used this month`
      : usage.period === "billing_period"
        ? `${used} credits used this month`
        : `${used} credits used in the last 30 days`;
  return { headline, detail: creditUsageItems(usage) };
}

export interface BreakdownRow {
  key: string;
  label: string;
  detail: string | null;
  credits: number;
}

/** Per-category credit spend rows, hiding zero-spend categories. */
export function breakdownRows(usage: CmoCreditUsage): BreakdownRow[] {
  const rows: BreakdownRow[] = [];
  if (usage.writingCredits > 0) {
    rows.push({
      key: "writing",
      label: "Strategy, writing and chat",
      detail: null,
      credits: usage.writingCredits,
    });
  }
  if (usage.picturesCredits > 0 || usage.picturesCount > 0) {
    rows.push({
      key: "pictures",
      label: "Pictures",
      detail:
        usage.picturesCount > 0
          ? `${usage.picturesCount.toLocaleString("en")} made`
          : null,
      credits: usage.picturesCredits,
    });
  }
  if (usage.shortVideosCredits > 0 || usage.shortVideosCount > 0) {
    rows.push({
      key: "short_videos",
      label: "Short videos",
      detail:
        usage.shortVideosCount > 0
          ? `${usage.shortVideosCount.toLocaleString("en")} made`
          : null,
      credits: usage.shortVideosCredits,
    });
  }
  if (usage.talkingVideosCredits > 0 || usage.talkingVideosCount > 0) {
    rows.push({
      key: "talking_videos",
      label: "Talking videos",
      detail:
        usage.talkingVideosCount > 0
          ? `${usage.talkingVideosCount.toLocaleString("en")} made`
          : null,
      credits: usage.talkingVideosCredits,
    });
  }
  if (usage.seoCredits > 0 || usage.seoCount > 0) {
    rows.push({
      key: "seo",
      label: "SEO audits and checks",
      detail: usage.seoCount > 0 ? plural(usage.seoCount, "run") : null,
      credits: usage.seoCredits,
    });
  }
  if (usage.otherCredits > 0) {
    rows.push({
      key: "other",
      label: "Other work",
      detail: null,
      credits: usage.otherCredits,
    });
  }
  return rows;
}

export type CreditsLevel = "normal" | "low" | "empty";

/** Remaining-credit share at or below which the sidebar indicator warns. */
export const LOW_CREDITS_RATIO = 0.15;

export interface CreditSummary {
  available: number;
  allowance: number | null;
  used: number;
  usedPercent: number;
  remainingRatio: number;
  remainingPercent: number;
  level: CreditsLevel;
  renews: string | null;
  rows: BreakdownRow[];
}

/**
 * Shared credit balance, remaining-share math, and spend breakdown read by
 * both Settings' CreditsCard and the sidebar's credits ring popover.
 */
export function creditSummary(billing: CmoOverview["billing"]): CreditSummary {
  const usage = billing.usage;
  const rows = usage ? breakdownRows(usage) : [];
  const allowance = usage?.allowanceCredits ?? null;
  const used = usage?.usedCredits ?? 0;
  const available = Math.max(0, Math.floor(billing.availableCredits));
  const usedPercent =
    allowance !== null && allowance > 0
      ? Math.min(100, Math.round((used / allowance) * 100))
      : 0;

  let remainingRatio: number;
  if (billing.availableCredits <= 0) {
    remainingRatio = 0;
  } else if (allowance !== null && allowance > 0) {
    remainingRatio = Math.min(
      1,
      Math.max(0, billing.availableCredits / allowance),
    );
  } else if (used > 0) {
    remainingRatio = Math.min(
      1,
      Math.max(0, billing.availableCredits / (billing.availableCredits + used)),
    );
  } else {
    remainingRatio = 1;
  }

  const remainingPercent = Math.round(remainingRatio * 100);
  const level: CreditsLevel =
    billing.availableCredits <= 0
      ? "empty"
      : remainingRatio <= LOW_CREDITS_RATIO
        ? "low"
        : "normal";
  const renews =
    billing.periodEnd?.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }) ?? null;

  return {
    available,
    allowance,
    used,
    usedPercent,
    remainingRatio,
    remainingPercent,
    level,
    renews,
    rows,
  };
}

/**
 * Settings: available credits, current period usage bar, category breakdown,
 * and plain-English per-item costs so an owner sees where credits went.
 */
export function CreditsCard({
  billing,
  topUp,
}: {
  billing: CmoOverview["billing"];
  topUp: StartTopUp | null;
}) {
  const usage = billing.usage;
  const {
    available,
    allowance,
    used,
    usedPercent: pct,
    renews,
    rows,
  } = creditSummary(billing);

  return (
    <section className="card">
      <h3>Credits</h3>
      <div className="li">
        <span className="grow">
          <span className="v num">{available.toLocaleString("en")}</span>{" "}
          <span className="note">credits available</span>
        </span>
        {topUp ? (
          <TopUpButton
            startTopUp={topUp}
            className="button button-secondary button-small"
          />
        ) : null}
      </div>
      {usage ? (
        <div className="credits-usage">
          <div className="credits-usage-head">
            <span className="note">
              {allowance !== null ? (
                used > allowance ? (
                  <>
                    <span className="num">{formatCredits(used)}</span> credits
                    used this month ({allowance.toLocaleString("en")}/mo plan)
                  </>
                ) : (
                  <>
                    <span className="num">{formatCredits(used)}</span> of{" "}
                    <span className="num">
                      {allowance.toLocaleString("en")}
                    </span>{" "}
                    monthly credits used
                  </>
                )
              ) : used > 0 ? (
                <>
                  <span className="num">{formatCredits(used)}</span> credits
                  used in the last 30 days
                </>
              ) : (
                "No credits used in the last 30 days."
              )}
            </span>
            {allowance !== null && renews ? (
              <span className="note">Renews {renews}</span>
            ) : null}
          </div>
          {allowance !== null ? (
            <span
              className="uprogress"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              aria-label="Monthly credits used"
            >
              <span style={{ width: `${pct}%` }} />
            </span>
          ) : null}
          {rows.length > 0 ? (
            <div className="credits-breakdown">
              <p className="credits-subhead">Where your credits went</p>
              <ul className="list">
                {rows.map((row) => (
                  <li key={row.key} className="li">
                    <span className="grow">
                      {row.label}
                      {row.detail ? (
                        <span className="note"> · {row.detail}</span>
                      ) : null}
                    </span>
                    <span className="note num">
                      {formatCredits(row.credits)} credits
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : allowance !== null ? (
            <p className="note">
              Spend shows here once {AGENT_NAME} starts making your month.
            </p>
          ) : null}
        </div>
      ) : null}
      <p className="note">
        Each generated image starts at 1 credit. Cuso can make several versions
        or slides. Each counts separately. Other models cost more. A short video
        costs about 14 credits, a talking video 60 to 250, and a weekly SEO
        audit 750. Failed runs are not charged.
      </p>
    </section>
  );
}
