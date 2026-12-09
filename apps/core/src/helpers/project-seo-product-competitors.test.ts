import { describe, expect, it } from "vitest";
import type { SeoStrategyPayload } from "@/schemas/project-seo-strategy.schema";
import {
  buildSeoProductCompetitors,
  publicSeoBusiness,
} from "./project-seo-product-competitors";

const validUrl = (raw: string) => {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.href
      : null;
  } catch {
    return null;
  }
};

describe("publicSeoBusiness", () => {
  it("extracts verified site and competitor business models while sanitizing URLs", () => {
    const parsed = publicSeoBusiness(
      {
        site: { model: "one-time", quote: "Pro $9.99 once" },
        competitors: [
          {
            host: "www.apphousekitchen.com",
            product: true,
            name: "AlDente",
            model: "freemium",
            quote: "Free & Pro",
            url: "https://apphousekitchen.com/aldente/",
            pricingUrl: "https://apphousekitchen.com/pricing",
            source: "discovered",
          },
          {
            host: "blog.example.com",
            product: false,
            name: null,
            model: "unknown",
            quote: null,
            url: "javascript:alert(1)",
            source: "owner",
          },
        ],
        conflict: "3 of 3 competing products are free",
      },
      validUrl,
    );
    expect(parsed).toEqual({
      site: { model: "one-time", quote: "Pro $9.99 once" },
      competitors: [
        {
          host: "apphousekitchen.com",
          product: true,
          name: "AlDente",
          model: "freemium",
          quote: "Free & Pro",
          url: "https://apphousekitchen.com/aldente/",
          pricingUrl: "https://apphousekitchen.com/pricing",
          source: "discovered",
        },
        {
          host: "blog.example.com",
          product: false,
          name: null,
          model: "unknown",
          quote: null,
          source: "owner",
        },
      ],
      conflict: "3 of 3 competing products are free",
    });
  });

  it("returns undefined for absent or malformed business blocks", () => {
    expect(publicSeoBusiness(undefined, validUrl)).toBeUndefined();
    expect(publicSeoBusiness({ note: "skipped" }, validUrl)).toBeUndefined();
  });
});

describe("buildSeoProductCompetitors", () => {
  const baseStrategy = {
    verdict: "narrow",
    why: "test",
    groups: [],
    actions: [],
    observationId: "00000000-0000-4000-8000-000000000001",
    observedAt: "2026-12-06T12:00:00.000Z",
  } as unknown as SeoStrategyPayload;

  it("prioritizes seo-bot audit product rivals, enriches with traffic/keywords, and cross-links project rivals", () => {
    const strategy: SeoStrategyPayload = {
      ...baseStrategy,
      business: {
        site: { model: "one-time", quote: "$9.99" },
        competitors: [
          {
            host: "apphousekitchen.com",
            product: true,
            name: "AlDente",
            model: "freemium",
            quote: "Free & Pro",
            url: "https://apphousekitchen.com/aldente/",
            pricingUrl: "https://apphousekitchen.com/pricing",
            source: "discovered",
          },
          {
            host: "coconut-flavour.com",
            product: true,
            name: "coconutBattery",
            model: "freemium",
            quote: "Free / Plus",
            url: "https://coconut-flavour.com/coconutbattery/",
            pricingUrl: null,
            source: "owner",
          },
          {
            host: "techblog.example",
            product: false,
            name: null,
            model: "unknown",
            quote: null,
            source: "owner",
          },
        ],
        conflict: null,
      },
      markets: {
        outside: 0.2,
        siteVisits: false,
        rows: [],
        hosts: [
          {
            host: "battery-sensei.app",
            role: "site",
            etv: 0,
            fetchedAt: "2026-12-06T12:00:00.000Z",
            unavailable: false,
          },
          {
            host: "apphousekitchen.com",
            role: "product",
            etv: 10710,
            fetchedAt: "2026-12-06T12:00:00.000Z",
            unavailable: false,
          },
          {
            host: "coconut-flavour.com",
            role: "product",
            etv: 4072,
            fetchedAt: "2026-12-06T12:00:00.000Z",
            unavailable: false,
          },
        ],
      },
      rivalKeywords: [
        {
          host: "apphousekitchen.com",
          total: 68,
          topicWords: [],
          rows: [],
        },
        {
          host: "coconut-flavour.com",
          total: 179,
          topicWords: [],
          rows: [],
        },
      ],
    };

    const result = buildSeoProductCompetitors(strategy, [
      {
        id: "comp-coco",
        name: "CoconutBattery",
        websiteUrl: "https://www.coconut-flavour.com/",
        pricingUrl: "https://www.coconut-flavour.com/plus",
      },
      {
        id: "comp-blog",
        name: "Tech Blog",
        websiteUrl: "https://techblog.example/",
        pricingUrl: null,
      },
      {
        id: "comp-unchecked",
        name: "BatFi",
        websiteUrl: "https://micropixels.software/apps/batfi",
        pricingUrl: null,
      },
    ]);

    expect(result).toEqual([
      {
        id: "comp-coco",
        name: "coconutBattery",
        host: "coconut-flavour.com",
        websiteUrl: "https://coconut-flavour.com/coconutbattery/",
        pricingUrl: "https://www.coconut-flavour.com/plus",
        source: "both",
        priceModel: "freemium",
        priceQuote: "Free / Plus",
        estimatedMonthlyVisits: 4072,
        keywordCount: 179,
        trackedCompetitorId: "comp-coco",
        auditStatus: "product",
      },
      {
        id: "audit:apphousekitchen.com",
        name: "AlDente",
        host: "apphousekitchen.com",
        websiteUrl: "https://apphousekitchen.com/aldente/",
        pricingUrl: "https://apphousekitchen.com/pricing",
        source: "audit",
        priceModel: "freemium",
        priceQuote: "Free & Pro",
        estimatedMonthlyVisits: 10710,
        keywordCount: 68,
        trackedCompetitorId: null,
        auditStatus: "product",
      },
      {
        id: "comp-unchecked",
        name: "BatFi",
        host: "micropixels.software",
        websiteUrl: "https://micropixels.software/apps/batfi",
        pricingUrl: null,
        source: "project",
        priceModel: null,
        priceQuote: null,
        estimatedMonthlyVisits: null,
        keywordCount: null,
        trackedCompetitorId: "comp-unchecked",
        auditStatus: "unchecked",
      },
      {
        id: "comp-blog",
        name: "Tech Blog",
        host: "techblog.example",
        websiteUrl: "https://techblog.example/",
        pricingUrl: null,
        source: "project",
        priceModel: null,
        priceQuote: null,
        estimatedMonthlyVisits: null,
        keywordCount: null,
        trackedCompetitorId: "comp-blog",
        auditStatus: "not_product",
      },
    ]);
  });

  it("backfills audit product competitors from markets.hosts and rivalKeywords for older observations without business", () => {
    const strategy: SeoStrategyPayload = {
      ...baseStrategy,
      markets: {
        outside: 0.1,
        siteVisits: false,
        rows: [],
        hosts: [
          {
            host: "battery-sensei.app",
            role: "site",
            etv: 0,
            fetchedAt: "2026-12-06T12:00:00.000Z",
            unavailable: false,
          },
          {
            host: "turtlebar.app",
            role: "product",
            etv: 29,
            fetchedAt: "2026-12-06T12:00:00.000Z",
            unavailable: false,
          },
          {
            host: "coconut-flavour.com",
            role: "product",
            etv: 4072,
            fetchedAt: "2026-12-06T12:00:00.000Z",
            unavailable: false,
          },
        ],
      },
      rivalKeywords: [
        {
          host: "coconut-flavour.com",
          total: 179,
          topicWords: [],
          rows: [],
        },
      ],
    };

    const result = buildSeoProductCompetitors(strategy, []);
    expect(
      result.map((row) => ({
        host: row.host,
        etv: row.estimatedMonthlyVisits,
        kw: row.keywordCount,
        source: row.source,
      })),
    ).toEqual([
      { host: "coconut-flavour.com", etv: 4072, kw: 179, source: "audit" },
      { host: "turtlebar.app", etv: 29, kw: null, source: "audit" },
    ]);
  });

  it("rejects unsafe/credentialed hosts, degrades oversized URLs without dropping business, and preserves auditStatus on duplicate tracked hosts", () => {
    const longUrl = `https://good.example.com/${"a".repeat(2500)}`;
    const parsed = publicSeoBusiness(
      {
        site: { model: "one-time", quote: "Pro $9 once" },
        competitors: [
          {
            host: "javascript://alert(1)/%0a",
            product: true,
            model: "free",
            quote: "Free",
            url: "javascript:alert(1)",
          },
          {
            host: "user:pass@evil.example.com",
            product: true,
            model: "free",
            quote: "Free",
          },
          {
            host: "127.0.0.1",
            product: true,
            model: "free",
            quote: "Free",
          },
          {
            host: "good.example.com",
            product: true,
            name: "GoodApp",
            model: "freemium",
            quote: "Free & Pro",
            url: longUrl,
            pricingUrl: "https://good.example.com/pricing",
          },
        ],
      },
      validUrl,
    );
    expect(parsed?.competitors).toEqual([
      {
        host: "good.example.com",
        product: true,
        name: "GoodApp",
        model: "freemium",
        quote: "Free & Pro",
        pricingUrl: "https://good.example.com/pricing",
      },
    ]);

    const merged = buildSeoProductCompetitors(
      { business: parsed ?? undefined },
      [
        {
          id: "tracked-1",
          name: "GoodApp Primary",
          websiteUrl: "https://good.example.com/",
          pricingUrl: null,
        },
        {
          id: "tracked-2",
          name: "GoodApp Alt",
          websiteUrl: "https://www.good.example.com/other",
          pricingUrl: null,
        },
      ],
    );
    expect(
      merged.map((row) => ({
        id: row.id,
        source: row.source,
        auditStatus: row.auditStatus,
      })),
    ).toEqual([
      { id: "tracked-1", source: "both", auditStatus: "product" },
      { id: "tracked-2", source: "project", auditStatus: "product" },
    ]);
  });
});
