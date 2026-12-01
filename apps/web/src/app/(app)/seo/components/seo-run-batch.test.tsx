import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import de from "../../../../../messages/de.json";
import en from "../../../../../messages/en.json";
import es from "../../../../../messages/es.json";
import { SeoRunBatchSummary } from "./seo-run-batch";
import { seoRunBatches } from "./seo-runs-model";
import { seoTestWorkspace } from "./seo-test-fixture";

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
});
