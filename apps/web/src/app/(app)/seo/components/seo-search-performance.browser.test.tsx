import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { commands, page } from "vitest/browser";
import { createFormats } from "@/i18n/time-format";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import { setLayoutTextScale } from "@/test/layout-text-scale";
import german from "../../../../../messages/de.json";
import english from "../../../../../messages/en.json";
import { SeoAgentHome } from "./seo-agent-home";
import {
  SEO_TEST_AUDIT,
  SEO_TEST_PAGE,
  SEO_TEST_PROJECT,
  seoTestKeyword,
  seoTestWorkspace,
} from "./seo-test-fixture";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

vi.mock("@/lib/actions/seo/console-export", () => ({}));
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
    getTaskById: vi.fn(async () => ({
      data: {
        id: "audit-task-1",
        assigneeId: "seo",
        files: [
          {
            id: "pdf-1",
            taskId: "audit-task-1",
            name: "seo-report-audit-task-1.pdf",
            mimeType: "application/pdf",
            fileUrl: "https://example.com/seo-report-audit-task-1.pdf",
            size: 1024,
            status: "READY",
            origin: "USER_UPLOAD",
            sourceUrl: null,
            createdAt: new Date(0),
            updatedAt: new Date(0),
            uploader: {
              type: "coworker",
              id: "seo",
              coworker: { id: "seo", name: "SEO", slug: "seo" },
            },
          },
        ],
      },
    })),
  },
}));

function makeSearchPerfFixture(): ProjectSeoWorkspace {
  const workspace = seoTestWorkspace();
  workspace.auditId = SEO_TEST_AUDIT;
  workspace.auditName = "sokosumi.com";
  workspace.websiteUrl = "https://sokosumi.com/";
  const auditId = "obs-audit-dec-4";
  workspace.observations = [
    {
      id: auditId,
      kind: "audit_full",
      source: "seo_coworker",
      observedAt: new Date("2026-12-04T12:00:00Z"),
      pageIds: [SEO_TEST_PAGE],
      scopeVersion: 2,
      sourceTaskId: "audit-task-1",
      countryCode: "US",
      languageCode: "en",
      devices: ["mobile", "desktop"],
      rulebookVersion: "v1",
      artifactHash: "hash-1",
      issues: 2,
      coverage: { checked: 40, skipped: 0, failed: 2 },
      planCandidates: [],
      auditPlan: {
        summary:
          "Search impressions are growing, while click-through stays low across the main pages.",
        strategy:
          "Fix title alignment on the lead feature page first, then publish comparison answers.",
        revisit: "Revisit once impressions cross 2,500 per month.",
        steps: [
          {
            kind: "content",
            pageUrl: "https://sokosumi.com/",
            action: "Align the home title with buyer search wording",
            why: "Core landing pages miss the exact terms searchers type.",
            order: "Title alignment lifts CTR before new pages are written.",
            nextCheck:
              "Check impressions and clicks 28 days after title updates.",
            actionIds: [],
          },
        ],
      },
    } as ProjectSeoWorkspace["observations"][number],
    {
      id: "obs-audit-dec-3",
      kind: "audit_full",
      source: "seo_coworker",
      observedAt: new Date("2026-12-03T12:00:00Z"),
      pageIds: [SEO_TEST_PAGE],
      scopeVersion: 2,
      sourceTaskId: "audit-task-0b",
      countryCode: "US",
      languageCode: "en",
      devices: ["mobile", "desktop"],
      rulebookVersion: "v1",
      artifactHash: "hash-0b",
      issues: 2,
      coverage: { checked: 40, skipped: 0, failed: 2 },
    },
    {
      id: "obs-audit-sep-22",
      kind: "audit_full",
      source: "seo_coworker",
      observedAt: new Date("2026-09-22T12:00:00Z"),
      pageIds: [SEO_TEST_PAGE],
      scopeVersion: 2,
      sourceTaskId: "audit-task-0",
      countryCode: "US",
      languageCode: "en",
      devices: ["mobile", "desktop"],
      rulebookVersion: "v1",
      artifactHash: "hash-0",
      issues: 3,
      coverage: { checked: 40, skipped: 0, failed: 3 },
    },
  ];
  workspace.auditSearchConsole = [
    {
      taskId: "audit-task-1",
      propertyId: "sc-domain:sokosumi.com",
      from: new Date("2026-09-03T00:00:00Z"),
      to: new Date("2026-12-01T00:00:00Z"),
      pageUrls: ["https://sokosumi.com/"],
      measuredPages: [],
      coverage: "complete",
      clicks: 8,
      impressions: 1383,
      ctr: 0.0058,
      averagePosition: 8.8,
      propertyTotals: {
        clicks: 8,
        impressions: 1383,
        ctr: 0.0058,
        averagePosition: 8.8,
      },
      opportunities: [],
      previous: null,
      queries: { rows: [], truncated: false },
    },
  ];
  const start = new Date("2026-09-03T12:00:00Z");
  const clickDays: Record<string, number> = {
    "2026-09-12": 1,
    "2026-09-25": 2,
    "2026-10-14": 1,
    "2026-10-29": 1,
    "2026-11-18": 2,
    "2026-11-30": 1,
  };
  const points: { date: string; value: number }[] = [];
  const impressionPoints: { date: string; value: number }[] = [];
  const ctrPoints: { date: string; value: number }[] = [];
  const positionPoints: { date: string; value: number }[] = [];
  for (let i = 0; i <= 90; i++) {
    const d = new Date(start.getTime() + i * 86_400_000);
    const iso = d.toISOString().slice(0, 10);
    const dayClicks = clickDays[iso] ?? 0;
    const dayImpressions = 10 + ((i * 7) % 18) + dayClicks * 12;
    points.push({ date: iso, value: dayClicks });
    impressionPoints.push({ date: iso, value: dayImpressions });
    ctrPoints.push({
      date: iso,
      value: dayImpressions ? dayClicks / dayImpressions : 0,
    });
    positionPoints.push({ date: iso, value: 9.8 - (i % 6) * 0.3 });
  }
  workspace.metricsStatus = "available";
  workspace.metrics = [
    {
      id: "sync:clicks",
      key: "clicks",
      label: "",
      unit: "count",
      source: "search_console",
      propertyId: "sc-domain:sokosumi.com",
      channel: "organic",
      from: "2026-09-03",
      to: "2026-12-02",
      timeZone: "UTC",
      observedAt: new Date("2026-12-03T00:00:00Z"),
      coverage: "complete",
      notes: [],
      value: 8,
      points,
    },
    {
      id: "sync:impressions",
      key: "impressions",
      label: "",
      unit: "count",
      source: "search_console",
      propertyId: "sc-domain:sokosumi.com",
      channel: "organic",
      from: "2026-09-03",
      to: "2026-12-02",
      timeZone: "UTC",
      observedAt: new Date("2026-12-03T00:00:00Z"),
      coverage: "complete",
      notes: [],
      value: 1383,
      points: impressionPoints,
    },
    {
      id: "sync:ctr",
      key: "ctr",
      label: "",
      unit: "ratio",
      source: "search_console",
      propertyId: "sc-domain:sokosumi.com",
      channel: "organic",
      from: "2026-09-03",
      to: "2026-12-02",
      timeZone: "UTC",
      observedAt: new Date("2026-12-03T00:00:00Z"),
      coverage: "complete",
      notes: [],
      value: 0.0058,
      points: ctrPoints,
    },
    {
      id: "sync:average_position",
      key: "average_position",
      label: "",
      unit: "position",
      source: "search_console",
      propertyId: "sc-domain:sokosumi.com",
      channel: "organic",
      from: "2026-09-03",
      to: "2026-12-02",
      timeZone: "UTC",
      observedAt: new Date("2026-12-03T00:00:00Z"),
      coverage: "complete",
      notes: [],
      value: 8.8,
      points: positionPoints,
    },
  ];
  workspace.keywords = [
    seoTestKeyword({
      id: "kw-1",
      keyword: "ai agent marketplace",
      volume: 6600,
      position: 7,
      checkedResults: 19,
      observationId: auditId,
    }),
    seoTestKeyword({
      id: "kw-2",
      keyword: "hire ai agents",
      volume: 4400,
      position: 12,
      checkedResults: 19,
      observationId: auditId,
    }),
    seoTestKeyword({
      id: "kw-3",
      keyword: "autonomous agent platform",
      volume: 3200,
      position: null,
      positionStatus: "not_in_range",
      checkedResults: 1,
      observationId: auditId,
    }),
    seoTestKeyword({
      id: "kw-4",
      keyword: "multi agent workflows",
      volume: 2420,
      position: 9,
      checkedResults: 19,
      observationId: auditId,
    }),
  ];
  workspace.timeline = [
    {
      id: "tl-1",
      kind: "audit",
      observationId: "obs-audit-sep-22",
      at: new Date("2026-09-22T12:00:00Z"),
      title: "Audit",
      detail: null,
    },
    {
      id: "tl-2",
      kind: "audit",
      observationId: "obs-audit-dec-3",
      at: new Date("2026-12-03T12:00:00Z"),
      title: "Audit",
      detail: null,
    },
    {
      id: "tl-3",
      kind: "audit",
      observationId: auditId,
      at: new Date("2026-12-04T12:00:00Z"),
      title: "Audit",
      detail: null,
    },
  ] as unknown as ProjectSeoWorkspace["timeline"];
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

async function mountSeoHome({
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
  await commands.setReducedMotion(true);
  onTestFinished(() => commands.setReducedMotion(false));
  await page.viewport(width, 1100);
  setLayoutTextScale(rootFontPx / 16);
  const root = document.documentElement;
  const previous = root.lang;
  root.lang = locale;
  root.classList.toggle("dark", dark);
  onTestFinished(() => {
    root.lang = previous;
    root.classList.remove("dark");
  });
  const workspace = makeSearchPerfFixture();
  const model = makeModel(workspace);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  // Seed PDF task files so SeoPlanPdfLink renders its ready outline button state.
  queryClient.setQueryData(
    [
      "seo-report-files",
      "org",
      "owner",
      SEO_TEST_PROJECT,
      "audit-task-1",
      false,
      undefined,
      undefined,
    ],
    {
      links: [
        {
          format: "pdf",
          name: "seo-report-audit-task-1.pdf",
          url: "https://example.com/seo-report-audit-task-1.pdf",
        },
      ],
      recoverable: false,
      marketRecoverable: false,
      speedRecoverable: false,
    },
  );
  render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider
          locale={locale}
          timeZone="UTC"
          formats={createFormats()}
          messages={messages}
        >
          <SeoResultMessagesProvider messages={english.App.Seo}>
            <div className="bg-background text-foreground min-h-dvh p-4">
              <div className="mx-auto max-w-5xl">
                <SeoAgentHome model={model} />
              </div>
            </div>
          </SeoResultMessagesProvider>
        </NextIntlClientProvider>
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
}

describe("SEO Search performance responsive layout", () => {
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
      name: "mobile-320-16px",
      width: 320,
      dark: false,
      rootFontPx: 16,
      locale: "en" as const,
      messages: english,
    },
    {
      name: "mobile-320-20px",
      width: 320,
      dark: false,
      rootFontPx: 20,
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
    "renders Search performance without horizontal overflow ($name)",
    async ({ width, dark, rootFontPx, locale, messages }) => {
      await mountSeoHome({ width, dark, rootFontPx, locale, messages });

      const overflow = document.documentElement.scrollWidth - window.innerWidth;
      const handoff = document.querySelector(
        "[data-testid='seo-plan-handoff'], [data-testid='seo-plan-remaining']",
      );
      expect(
        document.querySelector('[data-testid="seo-plan-search"]'),
      ).toBeTruthy();
      const handoffButton = handoff?.querySelector("button");
      if (!handoff || !handoffButton)
        throw new Error("Missing plan handoff button");
      expect(overflow).toBeLessThanOrEqual(0);
      expect(
        Math.round(
          handoffButton.getBoundingClientRect().right -
            handoff.getBoundingClientRect().right,
        ),
      ).toBeLessThanOrEqual(0);
    },
    30_000,
  );
});
