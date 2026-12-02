import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it } from "vitest";
import { createFormats } from "@/i18n/time-format";
import messages from "../../../../../messages/en.json";
import { SeoCheckRunning } from "./seo-setup";
import { seoTestWorkspace } from "./seo-test-fixture";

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

  it("shows a queued check without the attention words", () => {
    renderCheck(withCheck({ taskId: "task-1" }));

    expect(screen.getByText(copy.runs.queued)).toBeInTheDocument();
    expect(screen.queryByText(copy.setup.checkAttentionBadge)).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
