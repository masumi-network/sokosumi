import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import tailwindcss from "@tailwindcss/postcss";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { type BrowserContext, chromium, type Page } from "playwright";
import postcss from "postcss";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createFormats } from "@/i18n/time-format";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import german from "../../../../../messages/de.json";
import english from "../../../../../messages/en.json";
import { SeoAgentHome } from "./seo-agent-home";
import { SeoRuns } from "./seo-runs";
import {
  SEO_TEST_AUDIT,
  SEO_TEST_PAGE,
  SEO_TEST_PROJECT,
  seoTestKeyword,
  seoTestWorkspace,
} from "./seo-test-fixture";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push() {}, refresh() {} }),
}));
vi.mock("@/lib/actions/seo/action", () => ({ mutateSeo: vi.fn() }));
vi.mock("@/lib/actions/seo-connections/action", () => ({
  disconnectSeoConnection: vi.fn(),
  startSeoConnectionOAuth: vi.fn(),
}));
vi.mock("@/lib/actions/seo/set-audit-archived", () => ({
  setSeoAuditArchivedAction: vi.fn(),
}));
vi.mock("@/lib/actions/seo/save-brief", () => ({
  saveSeoBriefAction: vi.fn(),
}));
vi.mock("@/lib/auth/auth.client", () => ({
  useSession: () => ({
    data: {
      user: { id: "owner" },
      session: { activeOrganizationId: "org" },
    },
    isPending: false,
  }),
}));
vi.mock("@/lib/clients/core.browser.client", () => ({
  coreClient: {
    getTaskById: vi.fn(async () => ({ data: { id: "t", files: [] } })),
  },
}));

const WEB_ROOT = path.resolve(import.meta.dirname, "../../../../..");
const CAPTURE_DIR = process.env.SEO_CAPTURE_DIR ?? "";

let context: BrowserContext;
let page: Page;
let profile: string;
let css: string;

function makeBatterySenseiFixture(): ProjectSeoWorkspace {
  const workspace = seoTestWorkspace();
  workspace.auditId = SEO_TEST_AUDIT;
  workspace.auditName = "battery-sensei.app";
  workspace.websiteUrl = "https://www.battery-sensei.app/";
  const basePage = workspace.pages[0];
  const extraUrls = [
    "https://www.battery-sensei.app/features",
    "https://www.battery-sensei.app/features/charge-limit",
    "https://www.battery-sensei.app/features/battery-health",
    "https://www.battery-sensei.app/guides/healthy-cycle-count-macbook",
    "https://www.battery-sensei.app/features/alert-presets",
    "https://www.battery-sensei.app/guides/should-i-keep-macbook-plugged-in",
    "https://www.battery-sensei.app/guides",
  ];
  const extraPages = extraUrls.map((url, idx) => ({
    ...basePage,
    id: `page-${idx + 2}`,
    url,
    primary: false,
  }));
  workspace.pages = [
    {
      ...basePage,
      id: SEO_TEST_PAGE,
      url: "https://www.battery-sensei.app/",
    },
    ...extraPages,
  ];
  const extraIds = extraPages.map((p) => p.id);
  workspace.scope = {
    ...workspace.scope,
    pageIds: [SEO_TEST_PAGE, ...extraIds],
  };

  const makeObs = (id: string, day: string, issues: number, withPlan = false) =>
    ({
      id,
      kind: "audit_full" as const,
      source: "seo_coworker" as const,
      observedAt: new Date(`${day}T12:00:00Z`),
      pageIds: [SEO_TEST_PAGE, ...extraIds.slice(0, 4)],
      scopeVersion: 2,
      sourceTaskId: `task-${id}`,
      countryCode: "US",
      languageCode: "en",
      devices: ["mobile", "desktop"],
      rulebookVersion: "v1",
      artifactHash: `hash-${id}`,
      issues,
      coverage: { checked: 578, skipped: 0, failed: issues },
      planCandidates: withPlan
        ? Array.from({ length: 10 }, (_, idx) => ({
            id: `cand-${idx}`,
            title: `Recommendation ${idx + 1}`,
            reason: "Improves click-through and rankings.",
            severity: idx < 3 ? "high" : "medium",
            pageUrl: "https://www.battery-sensei.app/",
          }))
        : [],
      ...(withPlan
        ? {
            auditPlan: {
              summary:
                "Search impressions are growing, while click-through stays low across core landing pages.",
              strategy:
                "Tighten landing page titles and ship comparison guides for MacBook battery queries.",
              revisit: "Revisit once monthly impressions cross 2,500.",
              steps: Array.from({ length: 5 }, (_, idx) => ({
                kind: "content" as const,
                pageUrl: "https://www.battery-sensei.app/",
                action: `First-wave move ${idx + 1}`,
                why: "High search demand.",
                order: "Do first.",
                nextCheck: "Recheck in 28 days.",
                actionIds: [],
              })),
            },
          }
        : {}),
    }) as unknown as ProjectSeoWorkspace["observations"][number];

  workspace.observations = [
    makeObs("obs-dec-4", "2026-12-04", 2, true),
    {
      id: "obs-dec-4-check",
      kind: "page_check",
      source: "seo_coworker",
      observedAt: new Date("2026-12-04T12:30:00Z"),
      pageIds: extraIds,
      scopeVersion: 2,
      sourceTaskId: "task-dec-4-check",
      countryCode: "US",
      languageCode: "en",
      devices: ["mobile", "desktop"],
      rulebookVersion: "v1",
      artifactHash: "hash-dec-4-check",
      issues: 0,
      coverage: { checked: 175, skipped: 0, failed: 0 },
    } as unknown as ProjectSeoWorkspace["observations"][number],
    makeObs("obs-dec-3", "2026-12-03", 2),
    makeObs("obs-dec-1", "2026-12-01", 2),
    makeObs("obs-nov-28", "2026-11-28", 2),
    makeObs("obs-nov-22", "2026-11-22", 2),
  ];

  workspace.runs = [
    {
      observationId: "obs-dec-4-check",
      kind: "page_check",
      observedAt: new Date("2026-12-04T12:30:00Z"),
      issues: 0,
      monitorId: null,
      batchPageCheck: true,
    },
    {
      observationId: "obs-dec-4",
      kind: "audit_full",
      observedAt: new Date("2026-12-04T12:00:00Z"),
      issues: 2,
      monitorId: null,
      batchPageCheck: false,
    },
    {
      observationId: "obs-dec-3",
      kind: "audit_full",
      observedAt: new Date("2026-12-03T12:00:00Z"),
      issues: 2,
      monitorId: null,
      batchPageCheck: false,
    },
    {
      observationId: "obs-dec-1",
      kind: "audit_full",
      observedAt: new Date("2026-12-01T12:00:00Z"),
      issues: 2,
      monitorId: null,
      batchPageCheck: false,
    },
    {
      observationId: "obs-nov-28",
      kind: "audit_full",
      observedAt: new Date("2026-11-28T12:00:00Z"),
      issues: 2,
      monitorId: null,
      batchPageCheck: false,
    },
    {
      observationId: "obs-nov-22",
      kind: "audit_full",
      observedAt: new Date("2026-11-22T12:00:00Z"),
      issues: 2,
      monitorId: null,
      batchPageCheck: false,
    },
  ] as unknown as ProjectSeoWorkspace["runs"];

  workspace.analyses = [
    {
      id: "an-running-full",
      kind: "audit_full",
      status: "requested",
      taskId: "task-running-full",
      pageIds: [SEO_TEST_PAGE],
      primaryPageId: SEO_TEST_PAGE,
      scopeVersion: 2,
      createdAt: new Date("2026-12-05T14:40:00Z"),
      batchId: "batch-running",
    },
  ] as unknown as ProjectSeoWorkspace["analyses"];

  workspace.analysisBatches = [
    {
      id: "batch-running",
      state: "running",
      startedAt: new Date("2026-12-05T14:40:00Z"),
      checks: [
        {
          analysisId: "an-running-full",
          kind: "audit_full",
          status: "requested",
          taskId: "task-running-full",
          pageIds: [SEO_TEST_PAGE],
          focusPageId: SEO_TEST_PAGE,
          needsAttention: false,
          savedAt: null,
          issues: null,
        },
        {
          analysisId: "an-running-check",
          kind: "page_check",
          status: "requested",
          taskId: "task-running-check",
          pageIds: extraIds,
          focusPageId: null,
          needsAttention: false,
          savedAt: null,
          issues: null,
        },
      ],
    },
    {
      id: "batch-done",
      state: "completed",
      startedAt: new Date("2026-12-04T11:50:00Z"),
      checks: [
        {
          analysisId: "an-done-full",
          kind: "audit_full",
          status: "completed",
          taskId: "task-obs-dec-4",
          pageIds: [SEO_TEST_PAGE],
          focusPageId: SEO_TEST_PAGE,
          needsAttention: false,
          savedAt: new Date("2026-12-04T12:00:00Z"),
          issues: 2,
        },
        {
          analysisId: "an-done-check",
          kind: "page_check",
          status: "completed",
          taskId: "task-dec-4-check",
          pageIds: extraIds,
          focusPageId: null,
          needsAttention: false,
          savedAt: new Date("2026-12-04T12:30:00Z"),
          issues: 0,
        },
      ],
    },
  ];

  workspace.competitors = Array.from({ length: 128 }, (_, idx) => ({
    domain: `competitor-${idx}.com`,
    overlap: 1,
    keywords: 1,
  })) as unknown as ProjectSeoWorkspace["competitors"];

  workspace.auditSearchConsole = [
    {
      taskId: "task-obs-dec-4",
      propertyId: "sc-domain:battery-sensei.app",
      from: new Date("2026-09-04T00:00:00Z"),
      to: new Date("2026-12-02T00:00:00Z"),
      pageUrls: ["https://www.battery-sensei.app/"],
      measuredPages: [],
      coverage: "complete",
      clicks: 8,
      impressions: 1287,
      ctr: 0.0062,
      averagePosition: 8.8,
      propertyTotals: {
        clicks: 8,
        impressions: 1287,
        ctr: 0.0062,
        averagePosition: 8.8,
      },
      opportunities: [],
      previous: null,
      queries: { rows: [], truncated: false },
    },
  ];

  workspace.metricsStatus = "available";
  workspace.metrics = [
    {
      id: "sync:clicks",
      key: "clicks",
      label: "",
      unit: "count",
      source: "search_console",
      propertyId: "sc-domain:battery-sensei.app",
      channel: "organic",
      from: "2026-11-22",
      to: "2026-12-02",
      timeZone: "UTC",
      observedAt: new Date("2026-12-04T00:00:00Z"),
      coverage: "complete",
      notes: [],
      value: 8,
      points: [
        { date: "2026-11-22", value: 0 },
        { date: "2026-11-25", value: 2 },
        { date: "2026-11-28", value: 1 },
        { date: "2026-12-01", value: 3 },
        { date: "2026-12-02", value: 2 },
      ],
    },
  ];

  workspace.keywords = [
    seoTestKeyword({
      id: "kw-1",
      keyword: "macbook battery health",
      volume: 8200,
      position: 7,
      checkedResults: 19,
      observationId: "obs-dec-4",
    }),
    seoTestKeyword({
      id: "kw-2",
      keyword: "macbook charge limit",
      volume: 5670,
      position: 11,
      checkedResults: 19,
      observationId: "obs-dec-4",
    }),
  ];

  return workspace;
}

function makeModel(data: ProjectSeoWorkspace): SeoWorkspaceModel {
  return {
    data,
    filters: {
      tab: "agent",
      pageId: null,
      scopeId: null,
      from: null,
      to: null,
    },
    setFilters: vi.fn(async () => {}),
    setKeywordSearch: vi.fn(),
    keywordSearch: "",
    pending: false,
    updating: false,
    invalidDates: false,
    viewerKey: "org:owner",
    execute: vi.fn(),
    openChat: vi.fn(),
    showActions: vi.fn(),
    waitingForGoogle: false,
    reviewDismissals: new Set(),
    chatOpen: false,
    setChatOpen: vi.fn(),
    chatDraft: null,
    setChatDraft: vi.fn(),
    canManage: true,
    canRun: true,
    statisticsSync: {
      state: "idle",
      retry: vi.fn(),
      analytics: { state: "idle", retry: vi.fn() },
    },
    properties: { state: "idle", list: null },
  } as unknown as SeoWorkspaceModel;
}

beforeAll(async () => {
  const source = path.join(WEB_ROOT, "src/app/globals.css");
  css = (
    await postcss([tailwindcss()]).process(await readFile(source, "utf8"), {
      from: source,
    })
  ).css;
  if (CAPTURE_DIR) await mkdir(CAPTURE_DIR, { recursive: true });
  profile = await mkdtemp(
    path.join(WEB_ROOT, "node_modules/.seo-checks-timeline-"),
  );
  context = await chromium.launchPersistentContext(profile, {
    channel: existsSync(chromium.executablePath()) ? undefined : "chrome",
    chromiumSandbox: true,
  });
}, 60_000);

afterAll(async () => {
  await context?.close();
  if (profile) await rm(profile, { recursive: true, force: true });
});

beforeEach(async () => {
  page = await context.newPage();
});

afterEach(async () => {
  await page?.close();
});

async function mountChecksAndAgent({
  width,
  dark = false,
  rootFontPx = 16,
  locale = "en",
  messages = english,
}: {
  width: number;
  dark?: boolean;
  rootFontPx?: number;
  locale?: "en" | "de";
  messages?: typeof english;
}) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width, height: 1200 });
  const workspace = makeBatterySenseiFixture();
  const model = makeModel(workspace);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  queryClient.setQueryData(
    [
      "seo-report-files",
      "org",
      "owner",
      SEO_TEST_PROJECT,
      "task-obs-dec-4",
      false,
      undefined,
      undefined,
    ],
    {
      links: [
        {
          format: "pdf",
          name: "seo-report-task-obs-dec-4.pdf",
          url: "https://example.com/seo-report-task-obs-dec-4.pdf",
        },
      ],
      recoverable: false,
      marketRecoverable: false,
      speedRecoverable: false,
    },
  );
  const markup = renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider
        locale={locale}
        timeZone="UTC"
        formats={createFormats()}
        messages={messages}
      >
        <SeoResultMessagesProvider messages={english.App.Seo}>
          <div className="bg-background text-foreground min-h-dvh p-4">
            <div className="space-y-4">
              <div data-testid="checks-wrapper">
                <SeoRuns
                  model={model}
                  shown
                  versions={[
                    {
                      taskId: "task-obs-dec-4",
                      at: new Date("2026-12-04T12:00:00Z"),
                      kind: "audit_full",
                      canRecover: false,
                    },
                  ]}
                />
              </div>
              <SeoAgentHome model={model} />
            </div>
          </div>
        </SeoResultMessagesProvider>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  await page.setContent(
    `<!doctype html><html lang="${locale}" class="${dark ? "dark" : ""}" style="font-size:${rootFontPx}px"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css} .content-rise,.content-in,.chart-wipe,.bar-grow{animation:none!important;}</style></head><body class="bg-background text-foreground">${markup}</body></html>`,
  );
}

describe("SEO Checks timeline & brief layout", () => {
  it.each([
    {
      name: "desktop-1280-light",
      width: 1280,
      dark: false,
      rootFontPx: 16,
      locale: "en" as const,
      messages: english,
    },
    {
      name: "desktop-1280-dark",
      width: 1280,
      dark: true,
      rootFontPx: 16,
      locale: "en" as const,
      messages: english,
    },
    {
      name: "mobile-390-light",
      width: 390,
      dark: false,
      rootFontPx: 16,
      locale: "en" as const,
      messages: english,
    },
    {
      name: "mobile-320-20px-de",
      width: 320,
      dark: false,
      rootFontPx: 20,
      locale: "de" as const,
      messages: german,
    },
  ])(
    "renders Checks + Agent without horizontal overflow ($name)",
    async ({ name, width, dark, rootFontPx, locale, messages }) => {
      await mountChecksAndAgent({ width, dark, rootFontPx, locale, messages });
      if (CAPTURE_DIR) {
        await page.screenshot({
          path: path.join(CAPTURE_DIR, `${name}.png`),
          fullPage: true,
        });
      }
      const metrics = await page.evaluate(() => {
        const overflow =
          document.documentElement.scrollWidth - window.innerWidth;
        const checks = document.querySelector("[data-testid='checks-wrapper']");
        const checksRect = checks?.getBoundingClientRect();
        const stopButtons = Array.from(
          checks?.querySelectorAll<HTMLButtonElement>(
            "ol li button[aria-pressed]",
          ) ?? [],
        );
        const minStopPadTop = stopButtons.reduce((min, btn) => {
          const pad = Number.parseFloat(getComputedStyle(btn).paddingTop);
          return Math.min(min, pad);
        }, Number.POSITIVE_INFINITY);
        const minStopPadBottom = stopButtons.reduce((min, btn) => {
          const pad = Number.parseFloat(getComputedStyle(btn).paddingBottom);
          return Math.min(min, pad);
        }, Number.POSITIVE_INFINITY);
        const maxDotLineDelta = Array.from(
          checks?.querySelectorAll<HTMLLIElement>("ol > li") ?? [],
        ).reduce((max, item) => {
          const lineEl = item.querySelector<HTMLElement>("span.border-t");
          const dotEl = item.querySelector<Element>(
            "button > span.rounded-full, span > span.rounded-full, span > svg",
          );
          if (!lineEl || !dotEl) return max;
          const lineRect = lineEl.getBoundingClientRect();
          const dotRect = dotEl.getBoundingClientRect();
          const lineMid = lineRect.top + lineRect.height / 2;
          const dotMid = dotRect.top + dotRect.height / 2;
          return Math.max(max, Math.abs(lineMid - dotMid));
        }, 0);
        return {
          overflow,
          checksHeight: Math.round(checksRect?.height ?? 0),
          minStopPadTop,
          minStopPadBottom,
          maxDotLineDelta,
          inlineBatchTables: checks?.querySelectorAll("table").length ?? 0,
          hasScorecard: Boolean(
            document.querySelector("[data-testid='seo-plan-scorecard']"),
          ),
          hasEvidenceLine: Boolean(
            document.querySelector("[data-testid='seo-plan-evidence']"),
          ),
          hasSelectedBar: Boolean(
            document.querySelector("[data-testid='seo-runs-selected-bar']"),
          ),
        };
      });
      expect(metrics.overflow).toBeLessThanOrEqual(0);
      expect(metrics.minStopPadTop).toBeGreaterThanOrEqual(10);
      expect(metrics.minStopPadBottom).toBeGreaterThanOrEqual(10);
      expect(metrics.maxDotLineDelta).toBeLessThanOrEqual(1.5);
      expect(metrics.inlineBatchTables).toBe(0);
      expect(metrics.hasScorecard).toBe(false);
      expect(metrics.hasEvidenceLine).toBe(true);
      expect(metrics.hasSelectedBar).toBe(true);
      if (width >= 1024) {
        expect(metrics.checksHeight).toBeLessThanOrEqual(260);
      }
    },
    30_000,
  );

  it("keeps the sticky Agent header flush at the scrollport top with an opaque mask when scrolled", async () => {
    await mountChecksAndAgent({ width: 1280, dark: false });
    const stickyMetrics = await page.evaluate(() => {
      const container = document.querySelector<HTMLElement>(
        "[data-testid='checks-wrapper']",
      )?.parentElement?.parentElement;
      if (!container) return null;
      container.style.minHeight = "0";
      container.style.height = "600px";
      container.style.maxHeight = "600px";
      container.style.overflowY = "auto";
      container.style.overflowX = "hidden";
      const header = document.querySelector<HTMLElement>(
        "[data-testid='seo-plan-chat-header']",
      );
      if (!header) return null;
      const planSection = document.querySelector<HTMLElement>(
        "[data-testid='seo-plan-message']",
      );
      if (planSection) {
        // Ensure plenty of scrollable height beneath the header so it pins at top.
        const spacer = document.createElement("div");
        spacer.style.height = "1200px";
        planSection.appendChild(spacer);
      }
      container.scrollTop = 700;
      const containerRect = container.getBoundingClientRect();
      const headerRect = header.getBoundingClientRect();
      const innerCard = header.firstElementChild as HTMLElement | null;
      const innerCardRect = innerCard?.getBoundingClientRect() ?? null;
      const style = getComputedStyle(header);
      return {
        scrollTop: container.scrollTop,
        position: style.position,
        backgroundColor: style.backgroundColor,
        topGap: headerRect.top - containerRect.top,
        innerTopOffset: innerCardRect ? innerCardRect.top - headerRect.top : 0,
      };
    });
    if (CAPTURE_DIR) {
      await page.screenshot({
        path: path.join(CAPTURE_DIR, "desktop-1280-sticky.png"),
        clip: { x: 0, y: 0, width: 1280, height: 600 },
      });
    }
    expect(stickyMetrics).not.toBeNull();
    expect(stickyMetrics?.scrollTop).toBeGreaterThanOrEqual(650);
    expect(stickyMetrics?.position).toBe("sticky");
    expect(stickyMetrics?.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(stickyMetrics?.backgroundColor).not.toBe("transparent");
    expect(Math.abs(stickyMetrics?.topGap ?? 99)).toBeLessThanOrEqual(1);
    expect(stickyMetrics?.innerTopOffset ?? 0).toBeGreaterThanOrEqual(6);
  }, 30_000);
});
