import { fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it } from "vitest";
import messages from "../../../../../messages/en.json";
import { SeoAuditResearch } from "./seo-audit-research";
import { SeoSummaryTiles } from "./seo-summary-tiles";
import { seoTestObservation, seoTestWorkspace } from "./seo-test-fixture";

it("opens the verdict evidence on the SEO page and keeps research outside the rule count", () => {
  const workspace = seoTestWorkspace();
  const observation = seoTestObservation(workspace);
  const pageUrl = "https://example.test/guide";
  workspace.observations = [
    {
      ...observation,
      kind: "audit_full",
      coverage: { checked: 3, skipped: 2, failed: 0 },
      checklistBreakdown: {
        passed: 2,
        flagged: 1,
        gaps: [
          {
            pageUrl,
            device: "mobile",
          },
          {
            pageUrl,
            device: "desktop",
          },
        ],
        research: [
          {
            scope: "page",
            pageUrl,
            firstScreen: {
              probe: "desktop_first_screen",
              state: "unknown",
              label: "Download",
              record: "a".repeat(64),
              reason: "No verified viewport.",
            },
            trends: {
              note: "Relative interest",
              keywords: [
                {
                  keyword: "battery charging",
                  status: "not determined",
                  seasonal: null,
                  trend: "not determined",
                  change: null,
                  peakMonths: [],
                  note: "Too little history",
                },
              ],
            },
            stages: [
              { name: "seasonal", status: "completed" },
              {
                name: "editorial",
                status: "skipped",
                reason:
                  "The regular keyword list had already filled all 20 places.",
              },
              {
                name: "exploration",
                status: "unknown",
                reason: "This report has no saved exploration result.",
              },
            ],
          },
        ],
      },
    },
  ];
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoSummaryTiles workspace={workspace} />
      <SeoAuditResearch workspace={workspace} />
    </NextIntlClientProvider>,
  );
  const tile = screen.getByTestId("seo-summary-tests");
  expect(screen.getByText("Checks with a result")).toBeVisible();
  expect(tile).toHaveTextContent("3 of 5");
  const open = within(tile).getByText("View results");
  expect(open.closest("a")).toBeNull();
  fireEvent.click(open);
  expect(
    within(tile).getByText("2 passed, 1 flagged, 2 without a verdict"),
  ).toBeVisible();
  // The audit's own wording and rule ids stay out of the page: the reader gets a plain reason and the pages.
  expect(
    within(tile).queryByText("Field measurements were unavailable."),
  ).toBeNull();
  expect(tile).not.toHaveTextContent("EX-01");
  expect(
    within(tile).getByText(
      "A check has no verdict when the audit could not measure or judge it on a page.",
    ),
  ).toBeVisible();
  expect(screen.getByText("Audit research")).toBeVisible();
  expect(screen.getByText("Visitor action check")).toBeVisible();
  fireEvent.click(screen.getByText("Visitor action check"));
  expect(screen.getByText("No verified viewport.")).toBeVisible();
  fireEvent.click(screen.getByText("Google Trends"));
  const trends = screen.getByRole("table", {
    name: "Google Trends results for audited keywords",
  });
  expect(within(trends).getByText("battery charging")).toBeVisible();
  expect(within(trends).getByText("Too little history")).toBeVisible();
  expect(
    screen.queryByText(
      "The regular keyword list had already filled all 20 places.",
    ),
  ).toBeVisible();
});

it("keeps the last full audit's research visible after a focused check and with zero checklist rows", () => {
  const workspace = seoTestWorkspace();
  const focused = seoTestObservation(workspace);
  const pageUrl = "https://example.test/guide";
  const audit = {
    ...focused,
    id: "d1111111-1111-4111-8111-111111111111",
    kind: "audit_full" as const,
    coverage: { checked: 0, skipped: 0, failed: 0 },
    checklistBreakdown: {
      passed: 0,
      flagged: 0,
      gaps: [],
      research: [
        {
          scope: "page" as const,
          pageUrl,
          stages: [
            { name: "exploration" as const, status: "no_finding" as const },
          ],
        },
      ],
    },
  };
  workspace.observations = [focused, audit];
  const view = (w: typeof workspace) => (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoAuditResearch workspace={w} />
    </NextIntlClientProvider>
  );
  const mounted = render(view(workspace));
  expect(screen.getByText("No new finding")).toBeVisible();
  mounted.rerender(view({ ...workspace, observations: [audit] }));
  expect(screen.getByText("Audit research")).toBeVisible();
});

it("keeps a historical full audit's aggregate on the SEO page when per-rule evidence was not saved", () => {
  const workspace = seoTestWorkspace();
  workspace.observations = [
    {
      ...seoTestObservation(workspace),
      kind: "audit_full",
      coverage: { checked: 4, skipped: 2, failed: 0 },
      checklistBreakdown: {
        passed: null,
        flagged: null,
        gaps: [],
        research: [
          {
            scope: "page",
            pageUrl: "https://example.test/guide",
            stages: [{ name: "exploration", status: "unknown" }],
          },
        ],
      },
    },
  ];
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoSummaryTiles workspace={workspace} />
    </NextIntlClientProvider>,
  );
  const tile = screen.getByTestId("seo-summary-tests");
  fireEvent.click(within(tile).getByText("View results"));
  expect(tile).toHaveTextContent("4 of 6");
  expect(
    within(tile).getByText(
      "This audit saved totals only. A breakdown by check is unavailable.",
    ),
  ).toBeVisible();
});

it("compares HTML against settled JavaScript and never treats an incomplete capture as missing content", () => {
  const workspace = seoTestWorkspace();
  const html = { title: "Page", description: "", h1: "", words: 2, links: 1 };
  const rendered = { ...html, h1: "A custom story", words: 580 };
  workspace.observations = [
    {
      ...seoTestObservation(workspace),
      kind: "audit_full",
      checklistBreakdown: {
        passed: 1,
        flagged: 0,
        gaps: [],
        research: [
          {
            scope: "page",
            pageUrl: "https://example.test/",
            stages: [],
            crawlerViews: [
              { device: "desktop", html, rendered, settled: true },
              { device: "mobile", html, rendered: null, settled: false },
            ],
          },
        ],
      },
    },
  ];
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoAuditResearch workspace={workspace} />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByText("What crawlers can read"));
  fireEvent.click(screen.getByText(/Consider server rendering/));
  expect(screen.getByText("A custom story")).toBeVisible();
  expect(screen.getAllByText(/Consider server rendering/)).toHaveLength(1);
  expect(screen.getByText(/No comparison is possible/)).toBeVisible();
  const review = screen.getByText("Check against your code");
  expect(review.closest("details")).not.toHaveAttribute("open");
  fireEvent.click(review);
  const preview = review.closest("details")!.querySelector("pre")!;
  expect(preview.textContent).toContain("A custom story");
  expect(preview.textContent).toContain("Do not edit files");
  expect(preview.textContent).not.toContain("auditId");
});
