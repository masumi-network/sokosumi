import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it } from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "../../../../../messages/en.json";
import { SeoCheckRunning } from "./seo-setup";
import { seoTestWorkspace } from "./seo-test-fixture";
import { useSeoProgress } from "./use-seo-progress";

const copy = messages.App.Seo;
const NOW = new Date("2026-01-02T12:30:00Z");

function renderCheck(workspace: ProjectSeoWorkspace) {
  return render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      now={NOW}
      formats={createFormats()}
      messages={messages}
    >
      <SeoCheckRunning workspace={workspace} />
    </NextIntlClientProvider>,
  );
}

function withCheck(
  check: Partial<NonNullable<ProjectSeoWorkspace["activeCheck"]>>,
) {
  const workspace = seoTestWorkspace();
  workspace.activeCheck = {
    analysisId: "a1",
    kind: "audit_full",
    status: "requested",
    pageIds: workspace.scope.pageIds,
    createdAt: new Date("2026-01-02T12:00:00Z"),
    taskId: null,
    needsAttention: false,
    ...check,
  };
  return workspace;
}

afterEach(cleanup);

describe("SeoCheckRunning", () => {
  it("says a check waits for its owner and links to its Task", () => {
    renderCheck(withCheck({ taskId: "task-1", needsAttention: true }));

    expect(screen.getByText(copy.setup.checkAttentionBadge)).toBeVisible();
    // The words after the badge say the wait: a screen reader hears it once.
    expect(
      screen.getByText(copy.setup.checkAttentionBadge).closest("[aria-hidden]"),
    ).not.toBeNull();
    expect(
      screen.getByText(copy.setup.checkAttention, { exact: false }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: copy.openTask })).toHaveAttribute(
      "href",
      "/tasks/task-1",
    );
    expect(screen.queryByText(copy.runs.queued)).toBeNull();
  });

  it("says just now for a check that waits for its owner from its first minute", () => {
    renderCheck(
      withCheck({
        needsAttention: true,
        createdAt: new Date(NOW.getTime() - 20_000),
      }),
    );

    expect(
      screen.getByText(copy.setup.checkRequestedNow, { exact: false }),
    ).toBeVisible();
  });

  it("names no Task the reader cannot open", () => {
    renderCheck(withCheck({ taskId: null, needsAttention: true }));

    expect(screen.getByText(copy.setup.checkAttentionBadge)).toBeVisible();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it.each([
    ["task-1", copy.setup.checkRejected, 1],
    [null, copy.setup.checkRejectedHidden, 0],
  ] as const)(
    "says a rejected report keeps its Task open, and offers to cancel only a Task the reader can open (%s)",
    (taskId, words, links) => {
      renderCheck(
        withCheck({ status: "failed", taskId, needsAttention: true }),
      );

      expect(screen.getByText(words, { exact: false })).toBeVisible();
      expect(
        screen.queryByText(copy.setup.checkAttention, { exact: false }),
      ).toBeNull();
      expect(screen.queryAllByRole("link")).toHaveLength(links);
    },
  );

  it("confirms a newly accepted audit while waiting for the worker", () => {
    renderCheck(
      withCheck({
        taskId: "task-1",
        createdAt: new Date(NOW.getTime() - 10_000),
      }),
    );
    expect(screen.getByText(copy.analysis.starting)).toBeInTheDocument();
  });

  it("shows a long queue without implying the worker is starting", () => {
    renderCheck(withCheck({ taskId: "task-1" }));
    expect(screen.getByText(copy.runs.queued)).toBeInTheDocument();
    expect(screen.queryByText(copy.setup.checkAttentionBadge)).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
});

it("shows the cost check without a countdown or a delay warning", () => {
  renderCheck(
    withCheck({
      taskId: "task-1",
      status: "running",
      progress: {
        stage: "delivery",
        percent: 99,
        estimatedFinishAt: new Date(NOW.getTime() - 60_000),
      },
    }),
  );
  expect(screen.getByText("99% · Checking the final cost")).toBeVisible();
  expect(screen.queryByText(/min left|longer than/i)).toBeNull();
});

it("shows completed work and the worker ETA, holds it through missed and older polls, and resets per task", () => {
  const update = (percent: number | null, taskId = "task-1") =>
    withCheck({
      status: "running",
      taskId,
      progress:
        percent === null
          ? null
          : {
              percent,
              stage: "search",
              estimatedFinishAt: new Date(NOW.getTime() + 7 * 60_000),
            },
    });
  const { result, rerender } = renderHook(
    (data: ProjectSeoWorkspace) =>
      useSeoProgress(
        { data: data.activeCheck ? data : undefined },
        seoTestWorkspace(),
        "viewer",
      ),
    { initialProps: update(41) },
  );
  rerender(update(null));
  rerender(seoTestWorkspace());
  rerender(update(20));
  renderCheck(result.current);
  expect(screen.getByText("41% · Checking search results")).toBeVisible();
  expect(screen.getByText(/about 7 min left/)).toBeVisible();
  expect(screen.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "41",
  );
  rerender(update(68));
  expect(result.current.activeCheck?.progress?.percent).toBe(68);
  rerender(update(4, "task-2"));
  expect(result.current.activeCheck?.progress?.percent).toBe(4);
  rerender(update(null, "task-3"));
  expect(result.current.activeCheck?.progress).toBeNull();
});
