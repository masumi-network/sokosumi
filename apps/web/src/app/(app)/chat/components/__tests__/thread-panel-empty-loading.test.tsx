import type { ChatRoomMessage } from "@sokosumi/core-client";
import { act, render, screen } from "@testing-library/react";
import type { ReactNode, Ref } from "react";
import { describe, expect, it, vi } from "vitest";

import type { RoomComposerHandle } from "../room-composer";
import { ThreadPanel } from "../thread-panel";

// The thread's mute button loads the thread through a server action; a DOM
// test has no server to run it on (`thread-mute-button.test.tsx` covers it).
vi.mock("@/app/chat/actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/chat/actions")>()),
  getRoomThreadAction: async () => ({
    ok: true as const,
    value: { mutedAt: null },
  }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) => {
    if (key === "Thread.replyCount" && values) {
      return `replies:${values.count}`;
    }
    return key;
  },
}));

// Saving a thread as a document has its own test with the providers it needs.
vi.mock("../thread-save-document-button", () => ({
  ThreadSaveDocumentButton: () => <div data-testid="thread-save-document" />,
}));

vi.mock("../room-file-drop-zone", () => ({
  RoomFileDropZone: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));

vi.mock("../room-session-composer", () => ({
  RoomSessionComposer: ({ ref: _ref }: { ref?: Ref<RoomComposerHandle> }) => (
    <div data-testid="thread-composer" />
  ),
}));

vi.mock("../room-message-row", () => ({
  ChatMessageRow: ({
    message,
    isSaving,
  }: {
    message: ChatRoomMessage;
    isSaving?: boolean;
  }) => <div aria-busy={isSaving || undefined}>{`row-${message.id}`}</div>,
}));

vi.mock(
  "@/app/chat/components/transcript-viewport",
  () => import("./transcript-viewport-stub"),
);

function parentMessage(
  overrides: Partial<ChatRoomMessage> = {},
): ChatRoomMessage {
  return {
    id: "parent-1",
    roomId: "room-1",
    parentMessageId: null,
    content: "Parent",
    createdAt: new Date("2026-07-01T14:35:00.000Z"),
    editedAt: null,
    pinnedAt: null,
    deletedAt: null,
    mentions: [],
    reactions: [],
    threadReplyCount: 3,
    threadLastReplyAt: null,
    metadata: null,
    quote: null,
    membership: null,
    groupNameChange: null,
    unfurls: null,
    sender: {
      type: "user",
      user: {
        id: "user-1",
        name: "Ada",
        email: "ada@example.com",
        image: null,
        presence: "offline",
      },
    },
    ...overrides,
  };
}

function renderPanel(options: {
  isLoading: boolean;
  replies?: ChatRoomMessage[];
  onBack?: () => void;
  composerDisabledMessage?: string;
  savingMessageIds?: ReadonlySet<string>;
  saveDocumentStore?: { scope: "me" } | null;
}) {
  return render(
    <ThreadPanel
      parentMessage={parentMessage()}
      replies={options.replies ?? []}
      isLoading={options.isLoading}
      olderNextCursor={null}
      onLoadOlder={() => undefined}
      coworkersById={new Map()}
      coworkersBySlug={new Map()}
      mentionRecords={{}}
      draftKey="thread:parent-1"
      onSendReply={async () => ({ ok: true })}
      isSendingReply={false}
      onBack={options.onBack}
      onClose={() => undefined}
      onToggleReaction={() => undefined}
      roomId="room-1"
      composerDisabledMessage={options.composerDisabledMessage}
      savingMessageIds={options.savingMessageIds}
      saveDocumentStore={options.saveDocumentStore}
    />,
  );
}

describe("ThreadPanel empty vs loading", () => {
  it("shows loading, not empty, while replies are still fetching", async () => {
    // Regression: open thread used to paint "No replies yet" before the
    // fetch transition started (await mark-read first cleared messages with
    // isLoading still false). Loading must suppress empty.
    await act(async () => renderPanel({ isLoading: true, replies: [] }));

    expect(screen.getByText("Thread.loading")).toBeTruthy();
    expect(screen.queryByText("Thread.empty")).toBeNull();
  });

  it("shows a reply sent while replies are still loading", async () => {
    await act(async () =>
      renderPanel({
        isLoading: true,
        replies: [parentMessage({ id: "r1", parentMessageId: "parent-1" })],
      }),
    );

    expect(screen.getByText("row-r1")).toBeTruthy();
    expect(screen.getByText("Thread.loading")).toBeTruthy();
  });

  it("shows empty only after load settles with zero replies", async () => {
    await act(async () =>
      renderPanel({
        isLoading: false,
        replies: [],
      }),
    );

    expect(screen.getByText("Thread.empty")).toBeTruthy();
    expect(screen.queryByText("Thread.loading")).toBeNull();
  });

  it("shows Back instead of Close when opened from the thread list", async () => {
    await act(async () =>
      renderPanel({ isLoading: false, onBack: () => undefined }),
    );

    expect(screen.getByTestId("thread-panel-back")).toHaveAttribute(
      "aria-label",
      "Thread.back",
    );
    expect(screen.queryByLabelText("Thread.close")).toBeNull();
  });

  it("shows Close when opened from a message row", async () => {
    await act(async () => renderPanel({ isLoading: false }));

    expect(screen.getByLabelText("Thread.close")).toBeTruthy();
    expect(screen.queryByTestId("thread-panel-back")).toBeNull();
  });

  it("offers Save as document only where the room allows a store", async () => {
    const replies = [parentMessage({ id: "r1", parentMessageId: "parent-1" })];
    const { unmount } = await act(async () =>
      renderPanel({ isLoading: false, replies, saveDocumentStore: null }),
    );
    expect(screen.queryByTestId("thread-save-document")).toBeNull();
    unmount();

    await act(async () =>
      renderPanel({
        isLoading: false,
        replies,
        saveDocumentStore: { scope: "me" },
      }),
    );
    expect(screen.getByTestId("thread-save-document")).toBeTruthy();
  });

  it("marks only the rows whose change Core has not answered", async () => {
    await act(async () =>
      renderPanel({
        isLoading: false,
        replies: [
          parentMessage({ id: "reply-1", parentMessageId: "parent-1" }),
        ],
        savingMessageIds: new Set(["reply-1"]),
      }),
    );

    expect(screen.getByText("row-reply-1")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(screen.getByText("row-parent-1")).not.toHaveAttribute("aria-busy");
  });

  it("replaces the reply composer with the assigned-seat message when disabled", async () => {
    await act(async () =>
      renderPanel({
        isLoading: false,
        composerDisabledMessage: "Composer disabled",
      }),
    );

    expect(screen.queryByTestId("thread-composer")).toBeNull();
    expect(screen.getByText("Composer disabled")).toBeTruthy();
  });
});
