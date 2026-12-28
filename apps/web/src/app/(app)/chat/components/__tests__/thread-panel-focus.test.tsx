import type { ChatRoomMessage } from "@sokosumi/core-client";
import { act, fireEvent, render } from "@testing-library/react";
import { type ReactNode, type Ref, useImperativeHandle } from "react";
import { describe, expect, it, vi } from "vitest";

import type { RoomComposerHandle } from "../room-composer";
import type { PendingRoomQuote } from "../room-helpers";
import type { RoomSessionSendRequest } from "../room-session-composer";
import { ThreadPanel } from "../thread-panel";

const composerFocus = vi.hoisted(() => vi.fn());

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

vi.mock("../room-file-drop-zone", () => ({
  RoomFileDropZone: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));

vi.mock("../room-session-composer", () => ({
  RoomSessionComposer: ({
    ref,
    pendingQuote,
    onSetPendingQuote,
    onSend,
  }: {
    ref?: Ref<RoomComposerHandle>;
    pendingQuote: PendingRoomQuote | null;
    onSetPendingQuote: (quote: PendingRoomQuote) => void;
    onSend: (request: RoomSessionSendRequest) => void;
  }) => {
    useImperativeHandle(ref, () => ({
      attachFiles: () => undefined,
      focus: () => {
        composerFocus();
      },
    }));
    return (
      <>
        <div data-testid="composer-quote">{pendingQuote?.messageId}</div>
        <button
          type="button"
          onClick={() =>
            onSetPendingQuote({
              messageId: "quoted-1",
              authorName: "Ada",
              snippet: "quoted",
              attachments: [],
            })
          }
        >
          Quote pasted link
        </button>
        <button
          type="button"
          onClick={() =>
            onSend({
              content: "Reply",
              clientMessageId: "reply-1",
              attachments: [],
              mentionedIds: [],
              quote: pendingQuote
                ? { messageId: pendingQuote.messageId }
                : undefined,
            })
          }
        >
          Send reply
        </button>
      </>
    );
  },
}));

vi.mock("../room-message-row", () => ({
  ChatMessageRow: ({
    message,
    onQuote,
  }: {
    message: ChatRoomMessage;
    onQuote?: (message: ChatRoomMessage) => void;
  }) => (
    <button type="button" onClick={() => onQuote?.(message)}>
      {`quote-${message.id}`}
    </button>
  ),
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
    threadReplyCount: 1,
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

function renderThreadPanel(onSendReply = vi.fn(async () => ({ ok: true }))) {
  return render(
    <ThreadPanel
      parentMessage={parentMessage()}
      replies={[]}
      isLoading={false}
      olderNextCursor={null}
      onLoadOlder={() => undefined}
      coworkersById={new Map()}
      coworkersBySlug={new Map()}
      mentionRecords={{}}
      draftKey="thread:parent-1"
      onSendReply={onSendReply}
      isSendingReply={false}
      onClose={() => undefined}
      onToggleReaction={() => undefined}
      canQuote
      roomId="room-1"
    />,
  );
}

async function flushAnimationFrame() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
  });
}

describe("ThreadPanel composer focus", () => {
  it("quotes the selected message and focuses the thread composer after rAF", async () => {
    composerFocus.mockClear();
    const onSendReply = vi.fn(async () => ({ ok: true }));
    const { getByRole, getByTestId } = renderThreadPanel(onSendReply);

    const message = parentMessage();
    fireEvent.click(getByRole("button", { name: `quote-${message.id}` }));

    expect(getByTestId("composer-quote")).toHaveTextContent(message.id);
    expect(composerFocus).not.toHaveBeenCalled();

    await flushAnimationFrame();
    expect(composerFocus).toHaveBeenCalledTimes(1);

    await act(async () =>
      fireEvent.click(getByRole("button", { name: "Send reply" })),
    );
    expect(onSendReply).toHaveBeenCalledWith(
      expect.objectContaining({ quote: { messageId: message.id } }),
      expect.objectContaining({ messageId: message.id, authorName: "Ada" }),
    );
  });

  it("sets the quote from a pasted link without refocusing the composer", async () => {
    composerFocus.mockClear();
    const { getByRole, getByTestId } = renderThreadPanel();

    fireEvent.click(getByRole("button", { name: "Quote pasted link" }));

    expect(getByTestId("composer-quote")).toHaveTextContent("quoted-1");
    await flushAnimationFrame();
    expect(composerFocus).not.toHaveBeenCalled();
  });
});
