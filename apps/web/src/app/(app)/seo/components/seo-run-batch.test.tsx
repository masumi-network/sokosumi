import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import de from "../../../../../messages/de.json";
import en from "../../../../../messages/en.json";
import es from "../../../../../messages/es.json";
import { SeoRunBatchSummary } from "./seo-run-batch";
import { SeoRunDayHover } from "./seo-run-day";
import { SeoRuns } from "./seo-runs";
import { seoRunBatches } from "./seo-runs-model";
import { seoTestWorkspace } from "./seo-test-fixture";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

describe("SeoRunBatchSummary", () => {
  it.each([
    ["en", en],
    ["de", de],
    ["es", es],
  ] as const)(
    "includes the visible report label and site in each accessible name (%s)",
    (locale, messages) => {
      const workspace = seoTestWorkspace();
      const [home] = workspace.pages;
      workspace.pages = [
        { ...home, id: "a", url: "https://a.example.com/" },
        { ...home, id: "b", url: "https://b.example.com/" },
      ];
      // The page filter shows page a only: the read holds no analysis or result of the audit of b.
      workspace.analyses = [];
      workspace.observations = [];
      workspace.analysisBatches = [
        {
          id: "batch-1",
          state: "running",
          startedAt: new Date("2026-11-20T23:50:00Z"),
          checks: [
            {
              analysisId: "full-b",
              kind: "audit_full",
              status: "completed",
              taskId: "task-full-b",
              pageIds: ["b"],
              focusPageId: "b",
              needsAttention: false,
              savedAt: new Date("2026-11-21T00:10:00Z"),
              issues: 3,
            },
            {
              analysisId: "full-a",
              kind: "audit_full",
              status: "running",
              taskId: "task-full-a",
              pageIds: ["a"],
              focusPageId: "a",
              needsAttention: false,
              savedAt: null,
              issues: null,
            },
          ],
        },
      ];
      const [batch] = seoRunBatches(
        workspace,
        new Date("2026-11-21T01:00:00Z"),
      );
      render(
        <NextIntlClientProvider
          locale={locale}
          timeZone="UTC"
          messages={messages}
          formats={createFormats()}
        >
          <SeoRunBatchSummary
            batch={batch}
            model={{ data: workspace, pending: false, execute: vi.fn() }}
          />
        </NextIntlClientProvider>,
      );
      for (const site of ["a.example.com", "b.example.com"]) {
        const button = screen.getByRole("button", {
          name: (name) => name.includes(site),
        });
        expect(button).toBeEnabled();
        expect(button.getAttribute("aria-label")).toContain(
          button.textContent?.trim(),
        );
      }
    },
  );

  it.each([
    ["en", en],
    ["de", de],
    ["es", es],
  ] as const)(
    "keeps the failed status of a check whose Task holds the slot and names each Task link after its text (%s)",
    (locale, messages) => {
      const workspace = seoTestWorkspace();
      const [home] = workspace.pages;
      // Page x is not in the read: its audit has no site to name.
      workspace.pages = [{ ...home, id: "a", url: "https://a.example.com/" }];
      const failed = {
        kind: "audit_full" as const,
        status: "failed" as const,
        needsAttention: true,
        savedAt: null,
        issues: null,
      };
      workspace.analysisBatches = [
        {
          id: "batch-1",
          state: "failed",
          startedAt: new Date("2026-11-20T23:50:00Z"),
          checks: [
            {
              ...failed,
              analysisId: "full-a",
              taskId: "task-full-a",
              pageIds: ["a"],
              focusPageId: "a",
            },
            {
              ...failed,
              analysisId: "full-x",
              taskId: "task-full-x",
              pageIds: ["x"],
              focusPageId: "x",
            },
          ],
        },
      ];
      const [batch] = seoRunBatches(
        workspace,
        new Date("2026-11-21T00:00:00Z"),
      );
      render(
        <NextIntlClientProvider
          locale={locale}
          timeZone="UTC"
          messages={messages}
          formats={createFormats()}
        >
          <SeoRunBatchSummary
            batch={batch}
            model={{ data: workspace, pending: false, execute: vi.fn() }}
          />
        </NextIntlClientProvider>,
      );
      const { batch: copy } = messages.App.Seo.runs;
      const row = within(screen.getByRole("row", { name: /a\.example\.com/ }));
      expect(
        row.getByText(
          `${copy.checkStatus.failed} · ${messages.App.Seo.setup.checkAttentionBadge}`,
        ),
      ).toBeVisible();
      const link = row.getByRole("link", {
        name: /a\.example\.com/,
      });
      expect(link).toHaveAttribute("href", "/tasks/task-full-a");
      expect(link.getAttribute("aria-label")).toContain(
        link.textContent?.trim(),
      );
      // No site: the link keeps the name it shows.
      const unnamed = screen.getByRole("link", {
        name: messages.App.Seo.openTask,
      });
      expect(unnamed).toHaveAttribute("href", "/tasks/task-full-x");
      expect(unnamed).not.toHaveAttribute("aria-label");
    },
  );

  it("says a check waits for its owner, links to its Task, and does not call it late", () => {
    const workspace = seoTestWorkspace();
    const [home] = workspace.pages;
    workspace.pages = [
      { ...home, id: "a", url: "https://a.example.com/" },
      { ...home, id: "c", url: "https://c.example.com/" },
    ];
    const open = {
      status: "requested" as const,
      needsAttention: true,
      savedAt: null,
      issues: null,
    };
    workspace.analysisBatches = [
      {
        id: "batch-1",
        state: "running",
        startedAt: new Date("2026-11-20T20:00:00Z"),
        checks: [
          {
            ...open,
            analysisId: "full-a",
            kind: "audit_full",
            taskId: "task-full-a",
            pageIds: ["a"],
            focusPageId: "a",
          },
          {
            ...open,
            analysisId: "check-c",
            kind: "page_check",
            taskId: "task-check-c",
            pageIds: ["c"],
            focusPageId: null,
          },
        ],
      },
    ];
    // Five hours after the start: past the time the longest check takes.
    const [batch] = seoRunBatches(workspace, new Date("2026-11-21T01:00:00Z"));
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        messages={en}
        formats={createFormats()}
      >
        <SeoRunBatchSummary
          batch={batch}
          model={{ data: workspace, pending: false, execute: vi.fn() }}
        />
      </NextIntlClientProvider>,
    );
    const row = within(screen.getByRole("row", { name: /a\.example\.com/ }));
    expect(row.getByText(en.App.Seo.setup.checkAttentionBadge)).toBeVisible();
    // Each Task link says whose Task it opens, after the text it shows.
    const auditLink = row.getByRole("link", {
      name: "Open task for a.example.com",
    });
    expect(auditLink).toHaveAttribute("href", "/tasks/task-full-a");
    expect(auditLink).toHaveTextContent(en.App.Seo.openTask);
    const caption = screen.getByText(/Free page check · Needs attention/);
    expect(
      within(caption).getByRole("link", {
        name: "Open task for Free page check",
      }),
    ).toHaveAttribute("href", "/tasks/task-check-c");
    expect(
      screen.queryByText(new RegExp(en.App.Seo.setup.checkLate)),
    ).toBeNull();
    expect(
      screen.queryByText(en.App.Seo.runs.batch.checkStatus.requested),
    ).toBeNull();
  });

  it("shows no Task link and no trailing space for a check whose Task the reader cannot see", () => {
    const workspace = seoTestWorkspace();
    const [home] = workspace.pages;
    workspace.pages = [{ ...home, id: "a", url: "https://a.example.com/" }];
    workspace.analysisBatches = [
      {
        id: "batch-1",
        state: "running",
        startedAt: new Date("2026-11-20T23:50:00Z"),
        checks: [
          {
            analysisId: "full-a",
            kind: "audit_full",
            status: "requested",
            taskId: null,
            needsAttention: true,
            pageIds: ["a"],
            focusPageId: "a",
            savedAt: null,
            issues: null,
          },
        ],
      },
    ];
    const [batch] = seoRunBatches(workspace, new Date("2026-11-21T00:00:00Z"));
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        messages={en}
        formats={createFormats()}
      >
        <SeoRunBatchSummary
          batch={batch}
          model={{ data: workspace, pending: false, execute: vi.fn() }}
        />
      </NextIntlClientProvider>,
    );
    const status = screen.getByRole("cell", {
      name: en.App.Seo.setup.checkAttentionBadge,
    });
    expect(status.textContent).toBe(en.App.Seo.setup.checkAttentionBadge);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("qualifies filtered page-check-only hover fallbacks and keeps English report copy consistent under German locale", () => {
    const workspace = seoTestWorkspace();
    render(
      <NextIntlClientProvider
        locale="de"
        timeZone="UTC"
        messages={de}
        formats={createFormats()}
      >
        <SeoResultMessagesProvider messages={en.App.Seo}>
          <SeoRunDayHover
            workspace={workspace}
            day="Dec 5"
            previewLabel="Preview for Dec 5"
            nodes={[]}
            issues={0}
            pageCheckOnly
            pinned
            allowHover={false}
            onPinnedChange={vi.fn()}
            onDetails={vi.fn()}
          >
            <button type="button">Dec 5</button>
          </SeoRunDayHover>
        </SeoResultMessagesProvider>
      </NextIntlClientProvider>,
    );
    expect(screen.getByText("Page check · 0 rule issues")).toBeVisible();
    expect(screen.queryByText("No issues found")).toBeNull();
  });

  it("opens the clicked alert batch in the details dialog even when its day has no timeline stop yet", async () => {
    const workspace = seoTestWorkspace();
    const [home] = workspace.pages;
    workspace.pages = [
      { ...home, id: "a", url: "https://example.com/" },
      { ...home, id: "b", url: "https://shop.example.com/" },
    ];
    workspace.runs = [
      {
        observationId: "obs-dec-4",
        kind: "audit_full",
        observedAt: new Date("2026-12-04T12:00:00Z"),
        issues: 2,
        seconds: 600,
      },
    ];
    workspace.analysisBatches = [
      {
        id: "batch-dec-5",
        state: "running",
        startedAt: new Date("2026-12-05T14:40:00Z"),
        checks: [
          {
            analysisId: "full-a",
            kind: "audit_full",
            status: "running",
            taskId: "task-a",
            pageIds: ["a"],
            focusPageId: "a",
            needsAttention: false,
            savedAt: null,
            issues: null,
          },
          {
            analysisId: "full-b",
            kind: "audit_full",
            status: "requested",
            taskId: "task-b",
            pageIds: ["b"],
            focusPageId: "b",
            needsAttention: false,
            savedAt: null,
            issues: null,
          },
        ],
      },
    ];
    const model = {
      data: workspace,
      filters: {
        tab: "agent",
        pageId: null,
        scopeId: null,
        from: null,
        to: null,
      },
      setFilters: vi.fn(async () => {}),
      pending: false,
      updating: false,
      invalidDates: false,
      viewerKey: "org:owner",
      execute: vi.fn(),
    } as unknown as SeoWorkspaceModel;
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        messages={en}
        formats={createFormats()}
        now={new Date("2026-12-05T14:45:00Z")}
      >
        <SeoResultMessagesProvider messages={en.App.Seo}>
          <SeoRuns model={model} shown startCompact={false} />
        </SeoResultMessagesProvider>
      </NextIntlClientProvider>,
    );
    const alert = screen.getByTestId("seo-run-batch-alert");
    expect(alert).toHaveTextContent("shop.example.com");
    const detailsButton = within(alert).getByRole("button", {
      name: "View details",
    });
    fireEvent.click(detailsButton);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("shop.example.com")).toBeVisible();
    expect(within(dialog).getByText("example.com")).toBeVisible();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(detailsButton).toHaveFocus());
  });
});
