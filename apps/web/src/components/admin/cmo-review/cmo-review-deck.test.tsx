import type {
  AdminCmoReviewQueueItem,
  AdminCmoReviewQueueResponse,
  AdminCmoReviewStuckResponse,
} from "@sokosumi/core-client";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFormats } from "@/i18n/time-format";
import { TestQueryProvider } from "@/test/query-provider";

import messages from "../../../../messages/en.json";
import { CmoReviewDeck } from "./cmo-review-deck";

vi.mock("next/image", () => import("@/test/next-image"));

const actions = vi.hoisted(() => ({
  approve: vi.fn(),
  rewrite: vi.fn(),
  regenerate: vi.fn(),
  fetchQueue: vi.fn(),
  fetchStuck: vi.fn(),
  fetchBrand: vi.fn(),
  cancel: vi.fn(),
  cancelOverdue: vi.fn(),
  flag: vi.fn(),
  createUpload: vi.fn(),
  replaceMedia: vi.fn(),
}));

vi.mock("@/lib/actions/admin-cmo-review/action", () => ({
  approveAdminCmoReviewPostAction: actions.approve,
  rewriteAdminCmoReviewPostAction: actions.rewrite,
  regenerateAdminCmoReviewPostAction: actions.regenerate,
  fetchAdminCmoReviewQueueAction: actions.fetchQueue,
  fetchAdminCmoReviewStuckAction: actions.fetchStuck,
  fetchAdminCmoReviewBrandAction: actions.fetchBrand,
  cancelAdminCmoReviewPostAction: actions.cancel,
  cancelAdminCmoReviewOverdueAction: actions.cancelOverdue,
  flagAdminCmoReviewPostAction: actions.flag,
  createAdminCmoReviewMediaUploadAction: actions.createUpload,
  replaceAdminCmoReviewMediaAction: actions.replaceMedia,
}));

const POST_1: AdminCmoReviewQueueItem = {
  id: "11111111-1111-4111-8111-111111111111",
  projectId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  businessName: "Acme Labs",
  provider: "linkedin",
  format: "post",
  title: "Why daily shipping compounds",
  pillar: "Founder lessons",
  text: "Small daily releases beat big quarterly launches.",
  textLength: 49,
  textLimit: 3000,
  firstComment: null,
  scheduledAt: new Date("2026-12-16T10:00:00.000Z"),
  dueSoon: true,
  status: "SCHEDULED",
  revision: 2,
  reviewFindings: null,
  media: [],
  humanCall: null,
  history: [],
};

const POST_2: AdminCmoReviewQueueItem = {
  ...POST_1,
  id: "22222222-2222-4222-8222-222222222222",
  projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  businessName: "Beta Co",
  provider: "x",
  title: "Second post",
  pillar: "Product",
  text: "Here is the second post waiting for Alexa.",
  textLength: 42,
  textLimit: 280,
  scheduledAt: null,
  status: "DRAFT",
};

const LATER: AdminCmoReviewQueueItem = {
  ...POST_1,
  id: "33333333-3333-4333-8333-333333333333",
  title: "A post for next week",
  scheduledAt: new Date("2026-12-24T10:00:00.000Z"),
  dueSoon: false,
};

function queue(
  items: AdminCmoReviewQueueItem[],
  extra: Partial<AdminCmoReviewQueueResponse> = {},
): AdminCmoReviewQueueResponse {
  const dueSoonCount = items.filter((item) => item.dueSoon).length;
  return {
    items,
    totalPending: items.length,
    dueSoonCount,
    laterCount: items.length - dueSoonCount,
    projects: [
      {
        projectId: POST_1.projectId,
        businessName: POST_1.businessName,
        pendingCount: 1,
        dueSoonCount: 1,
      },
    ],
    nextCursor: null,
    humanCalls: [],
    remaking: [],
    ...extra,
  };
}

function renderDeck(
  items: AdminCmoReviewQueueItem[] = [POST_1, POST_2],
  extra: Partial<AdminCmoReviewQueueResponse> = {},
  stuck: AdminCmoReviewStuckResponse | null = null,
) {
  return render(
    <TestQueryProvider>
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        messages={messages}
        formats={createFormats()}
      >
        <CmoReviewDeck
          initialQueue={queue(items, extra)}
          initialStuck={stuck}
        />
      </NextIntlClientProvider>
    </TestQueryProvider>,
  );
}

const APPROVED = {
  ok: true,
  value: {
    id: POST_1.id,
    humanReview: {
      status: "approved",
      reviewerName: "Alexa",
      reviewedAt: "2026-12-14T12:00:00.000Z",
    },
  },
};

describe("CmoReviewDeck", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval"] });
    actions.fetchBrand.mockReturnValue(new Promise(() => {}));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows what the video review still found on a held post", () => {
    renderDeck([
      {
        ...POST_2,
        reviewFindings: [
          "[gemini video p0 @9.4s visual_glitch] Beat 4 shows a frozen photo.",
        ],
      },
    ]);
    screen.getByText("Not scheduled. The video review still found:");
    screen.getByText(
      "[gemini video p0 @9.4s visual_glitch] Beat 4 shows a frozen photo.",
    );
  });

  it("approves the active card and advances to the next card", async () => {
    actions.approve.mockResolvedValue(APPROVED);

    renderDeck();
    expect(
      screen.getByText("Why daily shipping compounds"),
    ).toBeInTheDocument();
    expect(screen.getByText("2 due in 48h")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Approve/i }));
    });
    expect(actions.approve).toHaveBeenCalledWith({
      input: { postId: POST_1.id },
    });

    await act(async () => {
      vi.advanceTimersByTime(200);
    });

    expect(screen.getByText("Second post")).toBeInTheDocument();
    expect(screen.getByText("1 due in 48h")).toBeInTheDocument();
  });

  it("sends the optional reason with the approval", async () => {
    actions.approve.mockResolvedValue(APPROVED);
    renderDeck([POST_1]);
    fireEvent.change(screen.getByPlaceholderText(/Reason \(optional\)/i), {
      target: { value: "Matches the brief" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Approve/i }));
    });
    expect(actions.approve).toHaveBeenCalledWith({
      input: { postId: POST_1.id, reason: "Matches the brief" },
    });
  });

  it("keeps posts due later collapsed until asked", () => {
    renderDeck([LATER]);
    expect(
      screen.getByText("Nothing due in the next 48 hours."),
    ).toBeInTheDocument();
    expect(screen.queryByText("A post for next week")).not.toBeInTheDocument();
    expect(screen.getByText("1 later")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show 1 later post" }));
    expect(screen.getByText("A post for next week")).toBeInTheDocument();
  });

  it("ignores browser modifier shortcuts (Cmd/Ctrl/Alt) and key repeats so Cmd+A and Cmd+R never trigger review actions", async () => {
    renderDeck();

    fireEvent.keyDown(window, { key: "a", metaKey: true });
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    fireEvent.keyDown(window, { key: "a", altKey: true });
    fireEvent.keyDown(window, { key: "a", repeat: true });
    fireEvent.keyDown(window, { key: "r", metaKey: true });
    fireEvent.keyDown(window, { key: "r", ctrlKey: true });
    fireEvent.keyDown(window, { key: "e", metaKey: true });

    expect(actions.approve).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("textbox", { name: /Rewrite post text/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByPlaceholderText(/Optional 1-line note/i),
    ).not.toBeInTheDocument();
  });

  it("approves with the A key", async () => {
    actions.approve.mockResolvedValue(APPROVED);
    renderDeck([POST_1]);
    await act(async () => {
      fireEvent.keyDown(window, { key: "a" });
    });
    expect(actions.approve).toHaveBeenCalledTimes(1);
  });

  it("prevents duplicate approve mutations on rapid double-click", async () => {
    let resolveApprove: (value: unknown) => void = () => {};
    actions.approve.mockReturnValue(
      new Promise((resolve) => {
        resolveApprove = resolve;
      }),
    );

    renderDeck();
    const approveButton = screen.getByRole("button", { name: /^Approve/i });

    fireEvent.click(approveButton);
    fireEvent.click(approveButton);

    expect(actions.approve).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveApprove(APPROVED);
    });
  });

  it("ignores stale filter-switch responses when a newer filter request finishes first", async () => {
    let resolveFirst: (value: unknown) => void = () => {};
    let resolveSecond: (value: unknown) => void = () => {};
    actions.fetchQueue
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSecond = resolve;
        }),
      );

    renderDeck();
    fireEvent.click(screen.getByRole("button", { name: "X" }));
    fireEvent.click(screen.getByRole("button", { name: "LinkedIn" }));

    await act(async () => {
      resolveSecond({ ok: true, value: queue([POST_1]) });
    });

    await act(async () => {
      resolveFirst({ ok: true, value: queue([POST_2]) });
    });

    expect(
      screen.getByText("Why daily shipping compounds"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Second post")).not.toBeInTheDocument();
  });

  it("supports inline rewrite and save & approve", async () => {
    actions.rewrite.mockResolvedValue({
      ok: true,
      value: {
        id: POST_1.id,
        text: "Updated copy by Alexa.",
        firstComment: null,
        status: "SCHEDULED",
        revision: 2,
        humanReview: {
          status: "approved",
          reviewerName: "Alexa",
          reviewedAt: "2026-12-14T12:00:00.000Z",
        },
      },
    });

    renderDeck([POST_1]);
    fireEvent.click(screen.getByRole("button", { name: /Rewrite/i }));

    const textarea = screen.getByRole("textbox", {
      name: /Rewrite post text/i,
    });
    fireEvent.change(textarea, {
      target: { value: "Updated copy by Alexa." },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Save & Approve/i }));
    });

    expect(actions.rewrite).toHaveBeenCalledWith({
      input: { postId: POST_1.id, text: "Updated copy by Alexa." },
    });

    await act(async () => {
      vi.advanceTimersByTime(200);
    });

    expect(
      screen.getByText("All caught up. Every upcoming post is Alexa-Approved!"),
    ).toBeInTheDocument();
  });

  it("shows Core's own count and limit, never a count of its own", () => {
    renderDeck([{ ...POST_2, textLength: 285 }]);
    expect(
      screen.getByText("285 of 280 characters, as the network counts them"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Rewrite/i }));
    expect(
      screen.getByText(
        "At most 280 characters, as the network counts them. Each link on X counts 23.",
      ),
    ).toBeInTheDocument();
  });

  it("regenerates with a target, a new kind and a note, and keeps the post in sight as remaking", async () => {
    actions.regenerate.mockResolvedValue({
      ok: true,
      value: {
        id: POST_1.id,
        humanReview: {
          status: "regenerating",
          reviewerName: "Alexa",
          reviewedAt: "2026-12-14T12:00:00.000Z",
          reviewedBy: { kind: "person", name: "Alexa Doe" },
          note: "Text cards only",
          requestedTarget: "both",
        },
      },
    });

    renderDeck([POST_1]);
    fireEvent.click(screen.getByRole("button", { name: /Regenerate/i }));
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    fireEvent.click(screen.getByRole("button", { name: "Image" }));
    fireEvent.change(screen.getByPlaceholderText(/Optional 1-line note/i), {
      target: { value: "Text cards only" },
    });

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: /Send to regenerate/i }),
      );
    });

    expect(actions.regenerate).toHaveBeenCalledWith({
      input: {
        postId: POST_1.id,
        target: "copy",
        note: "Text cards only",
        pieceKind: "image",
      },
    });
    const remaking = screen.getByTestId("cmo-review-remaking");
    expect(remaking).toHaveTextContent("Why daily shipping compounds");
    expect(remaking).toHaveTextContent("Remaking: waiting for Cuso to start");
  });

  it("shows who already reviewed a post, the reason and the text before and after", () => {
    renderDeck([
      {
        ...POST_1,
        history: [
          {
            action: "rewritten",
            at: "2026-12-14T12:00:00.000Z",
            by: { kind: "agent", name: "Review agent" },
            reason: "Hook was weak",
            textBefore: "Old words",
            textAfter: "Small daily releases beat big quarterly launches.",
          },
        ],
      },
    ]);
    expect(screen.getByText("Already done")).toBeInTheDocument();
    expect(screen.getByText("Agent")).toBeInTheDocument();
    expect(
      screen.getByText("Review agent rewrote the text"),
    ).toBeInTheDocument();
    expect(screen.getByText("Why: Hook was weak")).toBeInTheDocument();
    expect(screen.getByText("Old words")).toBeInTheDocument();
  });

  it("shows several stills of a video and plays it from a still", () => {
    renderDeck([
      {
        ...POST_1,
        media: [
          {
            url: "https://cdn.example.com/clip.mp4",
            mimeType: "video/mp4",
            kind: "video",
          },
        ],
      },
    ]);
    const frames = screen.getByTestId("cmo-review-video-frames");
    const still = frames.querySelector("video");
    expect(still?.getAttribute("preload")).toBe("metadata");
    Object.defineProperty(still, "duration", { value: 10 });
    fireEvent.loadedMetadata(still as HTMLVideoElement);
    const buttons = screen.getAllByRole("button", { name: /^Play from/ });
    expect(buttons).toHaveLength(5);
    expect(buttons[0]?.querySelector("video")?.getAttribute("src")).toBe(
      "https://cdn.example.com/clip.mp4#t=1.0",
    );
    fireEvent.click(buttons[2] as HTMLElement);
    expect(screen.queryByTestId("cmo-review-video-frames")).toBeNull();
  });

  it("answers a human call: shows the question and approves the post", async () => {
    actions.approve.mockResolvedValue(APPROVED);
    actions.fetchQueue.mockResolvedValue({ ok: true, value: queue([]) });
    renderDeck([], {
      humanCalls: [
        {
          ...POST_2,
          humanCall: {
            status: "open",
            note: "Commercial due today 20:30 UTC: approve, cancel or remake?",
            flaggedAt: "2026-12-14T12:00:00.000Z",
            by: { kind: "agent", name: "Review agent" },
          },
        },
      ],
    });
    const section = screen.getByTestId("cmo-review-human-calls");
    expect(section).toHaveTextContent("Needs a human call");
    expect(section).toHaveTextContent("Commercial due today 20:30 UTC");

    await act(async () => {
      fireEvent.click(
        screen.getAllByRole("button", { name: /^Approve/i })[0] as HTMLElement,
      );
    });
    expect(actions.approve).toHaveBeenCalledWith({
      input: { postId: POST_2.id },
    });
    expect(screen.queryByTestId("cmo-review-human-calls")).toBeNull();
  });

  it("lists a post remade from a human call under Remaking and rereads the queue", async () => {
    actions.regenerate.mockResolvedValue({
      ok: true,
      value: {
        id: POST_2.id,
        humanReview: {
          status: "regenerating",
          reviewerName: "Alexa",
          reviewedAt: "2026-12-14T12:00:00.000Z",
          requestedTarget: "both",
        },
      },
    });
    actions.fetchQueue.mockResolvedValue({ ok: false, error: {} });
    renderDeck([POST_1], {
      humanCalls: [
        {
          ...POST_2,
          humanCall: {
            status: "open",
            note: "Approve, cancel or remake?",
            flaggedAt: "2026-12-14T12:00:00.000Z",
            by: { kind: "agent", name: "Review agent" },
          },
        },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Remake" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send to remake" }));
    });
    expect(screen.getByTestId("cmo-review-remaking")).toHaveTextContent(
      "Second post",
    );
    expect(actions.fetchQueue).toHaveBeenCalledTimes(1);
  });

  it("does not reread the queue under a reason being typed, and a reason stays with its post", async () => {
    actions.fetchQueue.mockResolvedValue({ ok: true, value: queue([POST_2]) });
    renderDeck([POST_1], {
      remaking: [
        {
          id: POST_2.id,
          projectId: POST_2.projectId,
          businessName: POST_2.businessName,
          provider: POST_2.provider,
          title: POST_2.title,
          scheduledAt: POST_2.scheduledAt,
          target: "both",
          note: null,
          requestedAt: "2026-12-14T12:00:00.000Z",
          requestedBy: null,
          job: null,
        },
      ],
    });
    const input = screen.getByPlaceholderText(/Reason \(optional\)/i);
    fireEvent.change(input, { target: { value: "Fits the brief" } });
    await act(async () => {
      vi.advanceTimersByTime(61_000);
    });
    expect(actions.fetchQueue).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "" } });
    fireEvent.change(input, { target: { value: " " } });
    await act(async () => {
      vi.advanceTimersByTime(61_000);
    });
    expect(actions.fetchQueue).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Second post")).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Reason \(optional\)/i)).toHaveValue("");
  });

  it("asks before canceling a workspace's overdue posts and cancels no more than it showed", async () => {
    const overdueBefore = "2026-12-29T09:45:00.000Z";
    const failedId = "00000000-0000-4000-8000-000000000099";
    actions.cancelOverdue
      .mockResolvedValueOnce({
        ok: true,
        value: {
          projectId: POST_1.projectId,
          canceled: 20,
          failed: [{ id: failedId, message: "Already published" }],
          scheduledBefore: overdueBefore,
          more: true,
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        value: {
          projectId: POST_1.projectId,
          canceled: 6,
          failed: [],
          scheduledBefore: overdueBefore,
          more: true,
        },
      });
    actions.fetchStuck.mockResolvedValue({
      ok: true,
      value: {
        projects: [],
        total: 0,
        truncated: false,
        overdueBefore: new Date(overdueBefore),
      },
    });
    actions.fetchQueue.mockResolvedValue({ ok: true, value: queue([]) });
    renderDeck(
      [],
      {},
      {
        projects: [
          {
            projectId: POST_1.projectId,
            businessName: "Acme Labs",
            total: 30,
            overdueCount: 27,
            reasons: [
              { reason: "Social connection needs reconnecting", count: 27 },
              { reason: "Failed to publish", count: 3 },
            ],
            posts: [],
          },
        ],
        total: 30,
        truncated: false,
        overdueBefore: new Date(overdueBefore),
      },
    );
    const section = screen.getByTestId("cmo-review-stuck");
    expect(section).toHaveTextContent("Social connection needs reconnecting");

    fireEvent.click(screen.getByRole("button", { name: "Cancel overdue" }));
    expect(
      screen.getByText("Cancel 27 overdue posts for Acme Labs?"),
    ).toBeInTheDocument();
    expect(actions.cancelOverdue).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel 27 posts" }));
    });
    expect(actions.cancelOverdue).toHaveBeenCalledTimes(2);
    expect(actions.cancelOverdue).toHaveBeenNthCalledWith(1, {
      input: {
        projectId: POST_1.projectId,
        scheduledBefore: overdueBefore,
        count: 27,
        skipIds: [],
      },
    });
    expect(actions.cancelOverdue).toHaveBeenNthCalledWith(2, {
      input: {
        projectId: POST_1.projectId,
        scheduledBefore: overdueBefore,
        count: 6,
        skipIds: [failedId],
      },
    });
  });

  it("renders the empty state when no posts remain", () => {
    renderDeck([]);
    expect(
      screen.getByText("All caught up. Every upcoming post is Alexa-Approved!"),
    ).toBeInTheDocument();
  });
});
