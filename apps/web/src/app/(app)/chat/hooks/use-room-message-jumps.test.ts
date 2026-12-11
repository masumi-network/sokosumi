import type { ChatRoomMessage } from "@sokosumi/core-client";
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  listRoomMessagesAction,
  listThreadMessagesAction,
} from "@/app/chat/actions";
import {
  readThenMerge,
  TRANSCRIPT_SNAPSHOT_RETRIES,
} from "@/app/chat/utils/room-transcript-cache";
import { ROOM_HISTORY_WINDOW_LIMIT } from "@/app/chat/utils/room-transcript-ranges";

import { useRoomMessageJumps } from "./use-room-message-jumps";

vi.mock("@/app/chat/actions", () => ({
  getRoomThreadAction: vi.fn(),
  listRoomMessagesAction: vi.fn(),
  listThreadMessagesAction: vi.fn(),
}));

// The transcript and thread viewports answer landings; RoomsClient hands
// those answers to the hook, so the test owns them directly.
const landOnRoomMessage = vi.fn((_messageId: string) => false);
const landOnThreadMessage = vi.fn((_messageId: string) => false);

type Params = Parameters<typeof useRoomMessageJumps>[0];

function params(): Params {
  return {
    roomId: "room-1",
    readThenMerge,
    topLevelRoomMessages: [],
    threadParentMessage: null,
    isStillSelectedRoom: vi.fn(() => true),
    landOnRoomMessage,
    landOnThreadMessage,
    suppressStickToBottom: vi.fn(),
    releaseStickToBottomSuppress: vi.fn(),
    setSearchHoldOffBottom: vi.fn(),
    mergeRoomJumpWindow: vi.fn(),
    historicalThreadRef: { current: false },
    replaceThreadWindow: vi.fn(),
    handleOpenThreadFromMessage: vi.fn(async () => true),
  };
}

function message(): ChatRoomMessage {
  return {
    id: "message-1",
    roomId: "room-1",
    parentMessageId: null,
    content: "Hello",
    createdAt: new Date("2026-08-01T00:00:00Z"),
    deletedAt: null,
    editedAt: null,
    pinnedAt: null,
    sender: { type: "unknown" },
    mentions: [],
    reactions: [],
    threadReplyCount: 0,
    threadLastReplyAt: null,
    metadata: null,
    quote: null,
    membership: null,
    groupNameChange: null,
    unfurls: null,
  };
}

describe("useRoomMessageJumps", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    landOnRoomMessage.mockReturnValue(false);
    landOnThreadMessage.mockReturnValue(false);
  });

  it("discards an invalidated room window and releases its hold", async () => {
    const pending =
      Promise.withResolvers<
        Awaited<ReturnType<typeof listRoomMessagesAction>>
      >();
    vi.mocked(listRoomMessagesAction).mockReturnValue(pending.promise);
    const options = params();
    const { result } = renderHook(() => useRoomMessageJumps(options));

    const jump = result.current.handleJumpToMessage("message-1");
    expect(options.suppressStickToBottom).toHaveBeenCalledOnce();
    result.current.invalidateJump();
    pending.resolve({
      ok: true,
      value: { messages: [message()], nextCursor: "older" },
    });
    await expect(jump).resolves.toBe(false);

    expect(options.mergeRoomJumpWindow).not.toHaveBeenCalled();
    // The room jump lands in the transcript, so it asks the transcript alone:
    // an open thread renders its parent too, and answering from there would
    // end the jump with the transcript untouched.
    expect(landOnRoomMessage).toHaveBeenCalledTimes(1);
    expect(landOnThreadMessage).not.toHaveBeenCalled();
    expect(options.releaseStickToBottomSuppress).toHaveBeenCalledOnce();
    expect(options.setSearchHoldOffBottom).not.toHaveBeenCalled();
  });

  it("merges a small window around the target as a loaded range", async () => {
    const page = { messages: [message()], nextCursor: "older" };
    vi.mocked(listRoomMessagesAction).mockResolvedValue({
      ok: true,
      value: page,
    });
    landOnRoomMessage.mockReturnValueOnce(false).mockReturnValueOnce(true);
    const options = params();
    const { result } = renderHook(() => useRoomMessageJumps(options));

    await expect(result.current.handleJumpToMessage("message-1")).resolves.toBe(
      true,
    );

    expect(listRoomMessagesAction).toHaveBeenCalledExactlyOnceWith("room-1", {
      around: "message-1",
      limit: ROOM_HISTORY_WINDOW_LIMIT,
    });
    expect(options.mergeRoomJumpWindow).toHaveBeenCalledExactlyOnceWith(page);
    expect(landOnRoomMessage).toHaveBeenCalledTimes(2);
    expect(options.releaseStickToBottomSuppress).toHaveBeenCalledOnce();
  });

  it("retries an explicit target when a transcript change made its snapshot stale", async () => {
    const stale = { messages: [message()], nextCursor: "older" };
    const fresh = {
      messages: [{ ...message(), content: "edited" }],
      nextCursor: "older",
    };
    let revision = 0;
    vi.mocked(listRoomMessagesAction)
      .mockImplementationOnce(async () => {
        revision += 1;
        return { ok: true, value: stale };
      })
      .mockResolvedValueOnce({ ok: true, value: fresh });
    landOnRoomMessage.mockReturnValueOnce(false).mockReturnValueOnce(true);
    const options = params();
    options.readThenMerge = (request) => readThenMerge(request, () => revision);
    const { result } = renderHook(() => useRoomMessageJumps(options));
    await expect(result.current.handleJumpToMessage("message-1")).resolves.toBe(
      true,
    );
    expect(listRoomMessagesAction).toHaveBeenCalledTimes(2);
    expect(options.mergeRoomJumpWindow).toHaveBeenCalledExactlyOnceWith(fresh);
  });

  it("stops retrying an explicit target after a bounded number of stale snapshots", async () => {
    let revision = 0;
    vi.mocked(listRoomMessagesAction).mockImplementation(async () => {
      revision += 1;
      return {
        ok: true,
        value: { messages: [message()], nextCursor: "older" },
      };
    });
    const options = params();
    options.readThenMerge = (request) => readThenMerge(request, () => revision);
    const { result } = renderHook(() => useRoomMessageJumps(options));
    await expect(result.current.handleJumpToMessage("message-1")).resolves.toBe(
      false,
    );
    expect(listRoomMessagesAction).toHaveBeenCalledTimes(
      TRANSCRIPT_SNAPSHOT_RETRIES,
    );
    expect(options.mergeRoomJumpWindow).not.toHaveBeenCalled();
  });

  it("merges a search hit's window the same way instead of swapping the timeline", async () => {
    const hit = message();
    const page = { messages: [hit], nextCursor: "older" };
    vi.mocked(listRoomMessagesAction).mockResolvedValue({
      ok: true,
      value: page,
    });
    landOnRoomMessage.mockReturnValueOnce(false).mockReturnValueOnce(true);
    const options = params();
    const { result } = renderHook(() => useRoomMessageJumps(options));

    await result.current.handleSearchJump(hit);

    expect(listRoomMessagesAction).toHaveBeenCalledExactlyOnceWith("room-1", {
      around: hit.id,
      limit: ROOM_HISTORY_WINDOW_LIMIT,
    });
    expect(options.mergeRoomJumpWindow).toHaveBeenCalledExactlyOnceWith(page);
    expect(options.handleOpenThreadFromMessage).not.toHaveBeenCalled();
  });

  it("opens a loaded search parent and releases the hold when its reply is visible", async () => {
    const parent = message();
    const reply = { ...message(), id: "reply-1", parentMessageId: parent.id };
    const options = params();
    options.topLevelRoomMessages = [parent];
    landOnThreadMessage.mockReturnValue(true);
    const { result } = renderHook(() => useRoomMessageJumps(options));

    await result.current.handleSearchJump(reply);

    expect(options.handleOpenThreadFromMessage).toHaveBeenCalledWith(parent);
    expect(landOnThreadMessage).toHaveBeenCalledWith(reply.id);
    expect(options.releaseStickToBottomSuppress).toHaveBeenCalledOnce();
    expect(options.replaceThreadWindow).not.toHaveBeenCalled();
    // The transcript follows the thread: without this the reader lands on a
    // reply with the room still sitting on the newest message.
    expect(landOnRoomMessage).toHaveBeenCalledWith(parent.id);
  });

  it("replaces the thread window when the reply is not already loaded", async () => {
    const parent = message();
    const reply = { ...message(), id: "reply-1", parentMessageId: parent.id };
    const window = { messages: [reply], nextCursor: "older" };
    vi.mocked(listThreadMessagesAction).mockResolvedValue({
      ok: true,
      value: window,
    });
    landOnThreadMessage.mockReturnValueOnce(false).mockReturnValueOnce(true);
    const options = params();
    options.topLevelRoomMessages = [parent];
    const { result } = renderHook(() => useRoomMessageJumps(options));

    await result.current.handleSearchJump(reply);

    expect(listThreadMessagesAction).toHaveBeenCalledExactlyOnceWith(
      "room-1",
      parent.id,
      { around: reply.id },
    );
    expect(options.replaceThreadWindow).toHaveBeenCalledExactlyOnceWith(
      window.messages,
      window.nextCursor,
    );
    expect(options.historicalThreadRef.current).toBe(true);
    expect(options.releaseStickToBottomSuppress).not.toHaveBeenCalled();
  });
});
