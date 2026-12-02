import type {
  ProjectSeoAction,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../../../../../messages/en.json";
import { SeoActionDialog } from "./seo-agent-steps";
import {
  SEO_TEST_PAGE,
  seoTestObservation,
  seoTestWorkspace,
} from "./seo-test-fixture";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

afterEach(cleanup);

const OBSERVATION = "5b0f4c1e-4a55-4a43-9a41-0f2f4f7f2b10";
const FINDING = `${OBSERVATION}:f1`;
const DAY = new Date("2026-01-03T12:00:00Z");

function fix(patch: Partial<ProjectSeoAction> = {}): ProjectSeoAction {
  return {
    id: "a1",
    observationId: OBSERVATION,
    pageUrl: "https://example.com/",
    findingIds: [FINDING],
    title: "Add a title",
    why: "The page has no title.",
    effort: "low",
    expectedEffect: "Search results name the page.",
    edit: null,
    taskId: null,
    status: "recommended",
    kind: "fix",
    evidence: [],
    ...patch,
  };
}

/** A workspace whose check found one title issue on the page, with the fix the dialog shows. */
function workspace(rowId = "O-02", patch: Partial<ProjectSeoWorkspace> = {}) {
  const data = seoTestWorkspace();
  const observation = seoTestObservation(data);
  data.observations = [observation];
  data.findings = [
    {
      id: FINDING,
      observationId: OBSERVATION,
      pageUrl: "https://example.com/",
      device: null,
      rowId,
      title: "Missing title",
      severity: "major",
      evidence: [],
      sourceRef: "",
      observedAt: observation.observedAt,
    },
  ];
  return Object.assign(data, patch);
}

function model(data: ProjectSeoWorkspace, pending = false) {
  return {
    data,
    pending,
    execute: vi.fn(async () => true),
    operationKey: vi.fn((input: string) => `key:${input}`),
    checkInFlight: vi.fn(() => false),
  } as unknown as SeoWorkspaceModel;
}

function view(action: ProjectSeoAction, current: SeoWorkspaceModel) {
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <SeoActionDialog
        action={action}
        severity={null}
        model={current}
        onClose={() => {}}
        onCloseAutoFocus={() => {}}
      />
    </NextIntlClientProvider>
  );
}

function checkButton() {
  return screen.queryByRole("button", {
    name: /Check fix|Checking this page|A check is running/,
  });
}

describe("SEO action detail check", () => {
  it("offers a free check of the fix's page, and requests only that page in the market of its check", async () => {
    const user = userEvent.setup();
    const data = workspace();
    data.observations[0].countryCode = "DE";
    data.observations[0].languageCode = "de";
    const current = model(data);
    render(view(fix(), current));
    await user.click(screen.getByRole("button", { name: "Check fix" }));
    expect(current.execute).toHaveBeenCalledTimes(1);
    const [command, success] = vi.mocked(current.execute).mock.calls[0];
    expect(command).toEqual({
      kind: "request_analysis",
      body: {
        kind: "page_check",
        pageIds: [SEO_TEST_PAGE],
        keywords: [],
        countryCode: "DE",
        languageCode: "de",
        devices: ["mobile", "desktop"],
        competitorUrls: [],
        maxProviderCalls: 0,
        idempotencyKey: `key:${JSON.stringify(["fix-check", OBSERVATION, "a1", SEO_TEST_PAGE])}`,
      },
    });
    expect(success).toBe("Free page recheck requested.");
  });

  it("starts one check on a double press", async () => {
    const user = userEvent.setup();
    const current = model(workspace());
    let release!: (value: boolean) => void;
    vi.mocked(current.execute).mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    render(view(fix(), current));
    const button = screen.getByRole("button", { name: "Check fix" });
    await user.click(button);
    await user.click(button);
    expect(current.execute).toHaveBeenCalledTimes(1);
    release(true);
  });

  it("waits while the fix's page is being checked, and while any other check runs", () => {
    const checking = workspace();
    checking.analyses = [
      {
        id: "analysis-1",
        kind: "page_check",
        status: "running",
        taskId: null,
        pageIds: [SEO_TEST_PAGE],
        scopeVersion: 2,
        createdAt: new Date(),
      },
    ];
    const current = model(checking);
    const { rerender } = render(view(fix(), current));
    expect(checkButton()).toHaveAttribute("aria-disabled", "true");
    expect(checkButton()).toHaveAccessibleName("Checking this page");
    const other = workspace();
    other.analyses = [{ ...checking.analyses[0], kind: "rankings" }];
    rerender(view(fix(), model(other)));
    expect(checkButton()).toHaveAttribute("aria-disabled", "true");
    expect(checkButton()).toHaveAccessibleName("A check is running");
  });

  it.each([
    {
      name: "a Task that waits for its owner",
      status: "requested" as const,
      taskId: "check-task",
      note: "Your last check waits in its Task. Finish it to check this fix.",
    },
    {
      name: "a rejected report",
      status: "failed" as const,
      taskId: "check-task",
      note: "The last report was rejected. Its Task is still open: wait for it to finish, or cancel it to run another check.",
    },
    {
      name: "a rejected report of a hidden Task",
      status: "failed" as const,
      taskId: null,
      note: "The last report was rejected. Its Task is still open: a new check can start when it ends.",
    },
  ])(
    "says why the check waits for $name, and links its Task when the reader sees it",
    ({ status, taskId, note }) => {
      const data = workspace();
      data.activeCheck = {
        analysisId: "check",
        kind: "page_check",
        status,
        pageIds: [SEO_TEST_PAGE],
        createdAt: new Date(),
        taskId,
        needsAttention: true,
      };
      render(view(fix(), model(data)));
      const button = screen.getByRole("button", { name: "Check fix" });
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).not.toHaveAttribute("title");
      expect(button).toHaveAccessibleDescription(note);
      const link = screen.queryByRole("link", { name: "Open check task" });
      if (taskId) expect(link).toHaveAttribute("href", `/tasks/${taskId}`);
      else expect(link).toBeNull();
    },
  );

  it("keeps the blocked check button in the tab order, with its note, and does not run a check on a click", async () => {
    const user = userEvent.setup();
    const data = workspace();
    data.activeCheck = {
      analysisId: "check",
      kind: "page_check",
      status: "requested",
      pageIds: [SEO_TEST_PAGE],
      createdAt: new Date(),
      taskId: "check-task",
      needsAttention: true,
    };
    const current = model(data);
    render(view(fix(), current));
    const button = screen.getByRole("button", { name: "Check fix" });
    for (let step = 0; step < 20 && document.activeElement !== button; step++)
      await user.tab();
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleDescription(
      "Your last check waits in its Task. Finish it to check this fix.",
    );
    await user.click(button);
    expect(current.execute).not.toHaveBeenCalled();
  });

  it("shows what the later check read, and nothing while a check was only requested", () => {
    const current = model(workspace("O-02", { analyses: [] }));
    const { rerender } = render(view(fix(), current));
    expect(
      screen.queryByText(/Fixed in the check|Still failing in the check/),
    ).toBeNull();
    rerender(
      view(fix({ lastCheckResult: "failing", lastCheckAt: DAY }), current),
    );
    expect(
      screen.getByText("Still failing in the check on Jan 3, 2026"),
    ).toBeInTheDocument();
    rerender(
      view(fix({ lastCheckResult: "fixed", lastCheckAt: DAY }), current),
    );
    expect(
      screen.getByText("Fixed in the check on Jan 3, 2026"),
    ).toBeInTheDocument();
  });

  it("offers no check for a rule the free check cannot read, or without the edit right", () => {
    const { unmount } = render(view(fix(), model(workspace("P-06"))));
    expect(checkButton()).toBeNull();
    unmount();
    render(
      view(
        fix(),
        model(
          workspace("O-02", {
            availableActions: {
              ...seoTestWorkspace().availableActions,
              canEdit: false,
            },
          }),
        ),
      ),
    );
    expect(checkButton()).toBeNull();
  });

  it("offers the check for a fix that already has a Task", () => {
    render(
      view(
        fix({ status: "task_created", taskId: "task-1" }),
        model(workspace()),
      ),
    );
    expect(screen.getByRole("link", { name: /Open task/ })).toBeInTheDocument();
    expect(checkButton()).toBeEnabled();
  });
});
