import type { CmoCreditUsage } from "@sokosumi/core-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { cmoBilling } from "../../test-fixtures/cmo";
import {
  CreditsCard,
  creditUsageItems,
  formatCredits,
  monthSpendSummary,
} from "./credits-card";

function sampleUsage(patch: Partial<CmoCreditUsage> = {}): CmoCreditUsage {
  return {
    since: new Date("2026-12-01T00:00:00.000Z"),
    period: "billing_period",
    allowanceCredits: 25_000,
    usedCredits: 1_600,
    writingCredits: 320,
    picturesCredits: 336,
    picturesCount: 42,
    shortVideosCredits: 194,
    shortVideosCount: 14,
    talkingVideosCredits: 0,
    talkingVideosCount: 0,
    seoCredits: 750,
    seoCount: 1,
    otherCredits: 0,
    ...patch,
  };
}

describe("formatCredits and monthSpendSummary", () => {
  it("formats zero, tiny non-zero, and rounded whole credits cleanly", () => {
    expect(formatCredits(0)).toBe("0");
    expect(formatCredits(0.4)).toBe("< 1");
    expect(formatCredits(1249.6)).toBe("1,250");
  });

  it("summarizes billing-period and 30-day spend with item counts", () => {
    expect(monthSpendSummary(undefined)).toBeNull();
    expect(monthSpendSummary(sampleUsage({ usedCredits: 0 }))).toBeNull();

    expect(monthSpendSummary(sampleUsage())).toEqual({
      headline: "1,600 of 25,000 credits used this month",
      detail: "42 pictures, 14 short videos, 1 SEO audit",
    });

    expect(
      monthSpendSummary(
        sampleUsage({
          period: "last_30_days",
          allowanceCredits: null,
          usedCredits: 245,
          picturesCount: 0,
          shortVideosCount: 0,
          seoCount: 0,
        }),
      ),
    ).toEqual({
      headline: "245 credits used in the last 30 days",
      detail: null,
    });

    expect(
      creditUsageItems(
        sampleUsage({
          picturesCount: 1,
          shortVideosCount: 0,
          talkingVideosCount: 2,
          seoCount: 0,
        }),
      ),
    ).toBe("1 picture, 2 talking videos");
  });
});

describe("CreditsCard", () => {
  it("renders balance, monthly usage meter, category breakdown, and typical costs", () => {
    const html = renderToStaticMarkup(
      <CreditsCard
        billing={cmoBilling({
          tier: "growth",
          interval: "month",
          status: "active",
          periodEnd: new Date("2027-01-13T10:00:00.000Z"),
          availableCredits: 23_400.9,
          usage: sampleUsage(),
        })}
        topUp={null}
      />,
    );
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

    expect(text).toContain("23,400 credits available");
    expect(text).toContain("Each generated image starts at 1 credit.");
    expect(text).toContain("Each counts separately. Other models cost more.");
    expect(text).toContain("1,600 of 25,000 monthly credits used");
    expect(text).toContain("Renews 13 Jan");
    expect(text).toContain("Where your credits went");
    expect(text).toContain("Strategy, writing and chat");
    expect(text).toContain("320 credits");
    expect(text).toContain("Pictures · 42 made");
    expect(text).toContain("336 credits");
    expect(text).toContain("Short videos · 14 made");
    expect(text).toContain("194 credits");
    expect(text).toContain("SEO audits and checks · 1 run");
    expect(text).toContain("750 credits");
    // Zero-spend categories stay hidden to avoid clutter.
    expect(text).not.toContain("Talking videos");
    expect(text).not.toContain("Other work");
    expect(text).toContain("Failed runs are not charged.");
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="6"');
  });

  it("renders 30-day fallback copy without a progress bar when no plan is active", () => {
    const html = renderToStaticMarkup(
      <CreditsCard
        billing={cmoBilling({
          availableCredits: 49_800,
          hasTesterCredits: true,
          usage: sampleUsage({
            period: "last_30_days",
            allowanceCredits: null,
            usedCredits: 200,
            writingCredits: 200,
            picturesCredits: 0,
            picturesCount: 0,
            shortVideosCredits: 0,
            shortVideosCount: 0,
            seoCredits: 0,
            seoCount: 0,
          }),
        })}
        topUp={null}
      />,
    );
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

    expect(text).toContain("49,800 credits available");
    expect(text).toContain("200 credits used in the last 30 days");
    expect(text).toContain("Strategy, writing and chat");
    expect(html).not.toContain('role="progressbar"');
  });

  it("formats over-allowance spend without awkward 'X of Y' phrasing across card and month summary", () => {
    const usage = sampleUsage({
      period: "billing_period",
      allowanceCredits: 25_000,
      usedCredits: 81_919,
    });
    expect(monthSpendSummary(usage)?.headline).toBe(
      "81,919 credits used this month (25,000/mo plan)",
    );
    const html = renderToStaticMarkup(
      <CreditsCard
        billing={cmoBilling({
          tier: "growth",
          interval: "month",
          status: "active",
          availableCredits: 796_030,
          usage,
        })}
        topUp={null}
      />,
    );
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("81,919 credits used this month (25,000/mo plan)");
    expect(text).not.toContain("81,919 of 25,000");
  });
});
