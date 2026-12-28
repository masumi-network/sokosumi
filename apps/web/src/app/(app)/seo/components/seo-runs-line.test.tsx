import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";
import { createFormats } from "@/i18n/time-format";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import en from "../../../../../messages/en.json";
import { SeoRuns } from "./seo-runs";
import { seoTestWorkspace } from "./seo-test-fixture";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

type Run = NonNullable<ProjectSeoWorkspace["runs"]>[number];
type RunDiff = NonNullable<Run["runDiff"]>;

const runDiff = (patch: Partial<RunDiff>): RunDiff => ({
  from: new Date("2026-12-01T12:00:00Z"),
  to: new Date("2026-12-08T12:00:00Z"),
  comparable: true,
  new: [],
  newCount: 0,
  fixed: [],
  fixedCount: 0,
  stillOpen: [],
  stillOpenCount: 0,
  notCheckedAgain: 0,
  notCheckedBefore: 0,
  numbers: { issues: { from: 2, to: 2 }, moves: [], moveCount: 0 },
  ...patch,
});

/** The newest stop of a line with two full audits, the newer one with this comparison. */
function newestStop(
  diff: RunDiff,
  kind: Run["kind"] = "audit_full",
  passed?: number,
) {
  const workspace = seoTestWorkspace();
  workspace.observations = [];
  workspace.runs = [
    {
      observationId: "obs-dec-8",
      kind,
      observedAt: new Date("2026-12-08T12:00:00Z"),
      issues: 2,
      actionsCount: kind === "audit_full" ? 12 : null,
      runDiff: diff,
      recheck:
        passed === undefined
          ? undefined
          : {
              baselineAt: diff.from,
              actions: { passed, stillOpen: 7, partial: 0, unverified: 0 },
              findings: { passed: 0, stillOpen: 9, unverified: 0 },
            },
    },
    {
      observationId: "obs-dec-1",
      kind,
      observedAt: new Date("2026-12-01T12:00:00Z"),
      issues: 2,
      actionsCount: kind === "audit_full" ? 10 : null,
    },
  ] as ProjectSeoWorkspace["runs"];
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
      now={new Date("2026-12-09T09:00:00Z")}
    >
      <SeoResultMessagesProvider messages={en.App.Seo}>
        <SeoRuns model={model} shown />
      </SeoResultMessagesProvider>
    </NextIntlClientProvider>,
  );
  const stop = screen
    .getAllByRole("listitem")
    .find((item) => item.querySelector('time[datetime="2026-12-08"]'));
  if (!stop) throw new Error("no stop for Dec 8");
  return within(stop).getByRole("button");
}

it("tags a recommendations stop with its new and solved actions, in full words for screen readers", () => {
  const stop = newestStop(
    runDiff({ actions: { newCount: 3, solvedCount: 2 } }),
    "audit_full",
    1,
  );
  expect(stop).toHaveTextContent("12 recommendations");
  expect(stop).toHaveAccessibleName(/3 new actions/);
  expect(stop).toHaveAccessibleName(/1 action solved/);
  expect(within(stop).getByText("3 new")).toHaveAttribute("aria-hidden");
  expect(within(stop).getByText("1 solved")).toHaveAttribute("aria-hidden");
});

it("shows no tag with a zero count", () => {
  const stop = newestStop(
    runDiff({ actions: { newCount: 0, solvedCount: 0 } }),
    "audit_full",
    2,
  );
  expect(stop).toHaveAccessibleName(/2 actions solved/);
  expect(stop).not.toHaveTextContent(/new/);
});

it("shows no tags where the checks cannot be compared, or the stop counts no recommendations", () => {
  const actions = { newCount: 3, solvedCount: 2 };
  const notComparable = newestStop(
    runDiff({ comparable: false, reason: "market", actions }),
  );
  expect(notComparable).not.toHaveTextContent(/new|solved/);
  document.body.innerHTML = "";
  const pageCheck = newestStop(runDiff({ actions }), "page_check");
  expect(pageCheck).not.toHaveTextContent(/new|solved/);
});

it.each([0, undefined])(
  "does not claim disappearing issues were fixed when passes are %s",
  (passed) => {
    const stop = newestStop(
      runDiff({ actions: { newCount: 0, solvedCount: 2 } }),
      "audit_full",
      passed,
    );
    expect(stop).not.toHaveTextContent(/solved/);
  },
);
