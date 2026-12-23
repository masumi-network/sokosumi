import { act, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFormats } from "@/i18n/time-format";

import messages from "../../../../messages/en.json";
import { CmoReviewDeck } from "./cmo-review-deck";

vi.mock("next/image", () => import("@/test/next-image"));

const {
  approveActionMock,
  rewriteActionMock,
  regenerateActionMock,
  fetchQueueActionMock,
} = vi.hoisted(() => ({
  approveActionMock: vi.fn(),
  rewriteActionMock: vi.fn(),
  regenerateActionMock: vi.fn(),
  fetchQueueActionMock: vi.fn(),
}));

vi.mock("@/lib/actions/admin-cmo-review/action", () => ({
  approveAdminCmoReviewPostAction: approveActionMock,
  rewriteAdminCmoReviewPostAction: rewriteActionMock,
  regenerateAdminCmoReviewPostAction: regenerateActionMock,
  fetchAdminCmoReviewQueueAction: fetchQueueActionMock,
}));

const POST_1 = {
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
  status: "SCHEDULED" as const,
  reviewFindings: null as string[] | null,
  media: [],
};

const POST_2 = {
  id: "22222222-2222-4222-8222-222222222222",
  projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  businessName: "Beta Co",
  provider: "x",
  format: "post",
  title: "Second post",
  pillar: "Product",
  text: "Here is the second post waiting for Alexa.",
  textLength: 42,
  textLimit: 280,
  firstComment: null,
  scheduledAt: null,
  status: "DRAFT" as const,
  reviewFindings: null as string[] | null,
  media: [],
};

function renderDeck(items = [POST_1, POST_2]) {
  return render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={messages}
      formats={createFormats()}
    >
      <CmoReviewDeck
        initialQueue={{
          items,
          totalPending: items.length,
          projects: [
            {
              projectId: POST_1.projectId,
              businessName: POST_1.businessName,
              pendingCount: 1,
            },
          ],
          nextCursor: null,
        }}
      />
    </NextIntlClientProvider>,
  );
}

describe("CmoReviewDeck", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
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
    approveActionMock.mockResolvedValue({
      ok: true,
      value: {
        id: POST_1.id,
        humanReview: {
          status: "approved",
          reviewerName: "Alexa",
          reviewedAt: "2026-12-14T12:00:00.000Z",
        },
      },
    });

    renderDeck();
    expect(
      screen.getByText("Why daily shipping compounds"),
    ).toBeInTheDocument();
    expect(screen.getByText("2 left")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Approve/i }));
    });
    expect(approveActionMock).toHaveBeenCalledWith({
      input: { postId: POST_1.id },
    });

    await act(async () => {
      vi.advanceTimersByTime(200);
    });

    expect(screen.getByText("Second post")).toBeInTheDocument();
    expect(screen.getByText("1 left")).toBeInTheDocument();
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

    expect(approveActionMock).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("textbox", { name: /Rewrite post text/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByPlaceholderText(/Optional 1-line note/i),
    ).not.toBeInTheDocument();
  });

  it("prevents duplicate approve mutations on rapid double-click", async () => {
    let resolveApprove: (value: unknown) => void = () => {};
    approveActionMock.mockReturnValue(
      new Promise((resolve) => {
        resolveApprove = resolve;
      }),
    );

    renderDeck();
    const approveButton = screen.getByRole("button", { name: /Approve/i });

    fireEvent.click(approveButton);
    fireEvent.click(approveButton);

    expect(approveActionMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveApprove({
        ok: true,
        value: {
          id: POST_1.id,
          humanReview: {
            status: "approved",
            reviewerName: "Alexa",
            reviewedAt: "2026-12-14T12:00:00.000Z",
          },
        },
      });
    });
  });

  it("ignores stale filter-switch responses when a newer filter request finishes first", async () => {
    let resolveFirst: (value: unknown) => void = () => {};
    let resolveSecond: (value: unknown) => void = () => {};
    fetchQueueActionMock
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
      resolveSecond({
        ok: true,
        value: {
          items: [POST_1],
          totalPending: 1,
          projects: [
            {
              projectId: POST_1.projectId,
              businessName: POST_1.businessName,
              pendingCount: 1,
            },
          ],
          nextCursor: null,
        },
      });
    });

    await act(async () => {
      resolveFirst({
        ok: true,
        value: {
          items: [POST_2],
          totalPending: 1,
          projects: [
            {
              projectId: POST_2.projectId,
              businessName: POST_2.businessName,
              pendingCount: 1,
            },
          ],
          nextCursor: null,
        },
      });
    });

    expect(
      screen.getByText("Why daily shipping compounds"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Second post")).not.toBeInTheDocument();
  });

  it("supports inline rewrite and save & approve", async () => {
    rewriteActionMock.mockResolvedValue({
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

    expect(rewriteActionMock).toHaveBeenCalledWith({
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

  it("supports regenerate with target and optional note", async () => {
    regenerateActionMock.mockResolvedValue({
      ok: true,
      value: {
        id: POST_1.id,
        humanReview: {
          status: "regenerating",
          reviewerName: "Alexa",
          reviewedAt: "2026-12-14T12:00:00.000Z",
          note: "Sharper hook",
        },
      },
    });

    renderDeck([POST_1]);
    fireEvent.click(screen.getByRole("button", { name: /Regenerate/i }));
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    fireEvent.change(screen.getByPlaceholderText(/Optional 1-line note/i), {
      target: { value: "Sharper hook" },
    });

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: /Send to regenerate/i }),
      );
    });

    expect(regenerateActionMock).toHaveBeenCalledWith({
      input: {
        postId: POST_1.id,
        target: "copy",
        note: "Sharper hook",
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
