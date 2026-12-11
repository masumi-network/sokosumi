import type { ChatRoomMessage } from "@sokosumi/core-client";
import { act, renderHook } from "@testing-library/react";
import { type SetStateAction, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listRoomMessagesAction } from "@/app/chat/actions";
import { readThenMerge } from "@/app/chat/utils/room-transcript-cache";
import {
  emptyRoomTranscript,
  mergeRoomHeadPage,
  ROOM_HISTORY_WINDOW_LIMIT,
  type RoomTranscript,
} from "@/app/chat/utils/room-transcript-ranges";
import { useRoomBoundaryLoads } from "./use-room-boundary-loads";

vi.mock("@/app/chat/actions", () => ({
  listRoomMessagesAction: vi.fn(),
}));

type ReadResult = Awaited<ReturnType<typeof listRoomMessagesAction>>;

function message(id: string, minute: number): ChatRoomMessage {
  return {
    id,
    roomId: "room-1",
    parentMessageId: null,
    content: `body ${id}`,
    createdAt: new Date(
      `2026-08-01T00:${String(minute).padStart(2, "0")}:00.000Z`,
    ),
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

const olderPage: ReadResult = {
  ok: true,
  value: { messages: [message("m1", 1)], nextCursor: null },
};

/**
 * Mounts the hook over a real transcript. `revision` stands in for the
 * retained cache's: every transcript write advances it.
 */
function mount(options?: { isStillSelectedRoom?: (id: string) => boolean }) {
  const revision = { current: 0 };
  const onStale = vi.fn();
  const view = renderHook(
    ({ roomId }: { roomId: string | null }) => {
      const [transcript, setLocal] = useState<RoomTranscript>(() =>
        mergeRoomHeadPage(emptyRoomTranscript(), {
          messages: [message("m2", 2)],
          nextCursor: "m2",
        }),
      );
      const setTranscript = (update: SetStateAction<RoomTranscript>) => {
        revision.current += 1;
        setLocal(update);
      };
      const loads = useRoomBoundaryLoads({
        roomId,
        isStillSelectedRoom: options?.isStillSelectedRoom ?? (() => true),
        readThenMerge: (request) =>
          readThenMerge(request, () => revision.current),
        setTranscript,
        onStale,
      });
      return { ...loads, transcript };
    },
    { initialProps: { roomId: "room-1" as string | null } },
  );
  const ids = () => view.result.current.transcript.messages.map(({ id }) => id);
  return { ...view, revision, onStale, ids };
}

describe("useRoomBoundaryLoads", () => {
  beforeEach(() => {
    vi.mocked(listRoomMessagesAction).mockReset();
  });

  it("reads once when the row's tap and its observer fire in the same tick", async () => {
    vi.mocked(listRoomMessagesAction).mockResolvedValue(olderPage);
    const { result, ids } = mount();

    await act(async () => {
      result.current.loadBoundary("m2");
      result.current.loadBoundary("m2");
    });

    expect(listRoomMessagesAction).toHaveBeenCalledExactlyOnceWith("room-1", {
      cursor: "m2",
      limit: ROOM_HISTORY_WINDOW_LIMIT,
    });
    expect(ids()).toEqual(["m1", "m2"]);
    expect(result.current.boundaryStatus).toEqual({});
  });

  it("reads again when the transcript changed during the read, and merges only the second page", async () => {
    const first = Promise.withResolvers<ReadResult>();
    vi.mocked(listRoomMessagesAction)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(olderPage);
    const { result, revision, onStale, ids } = mount();

    act(() => result.current.loadBoundary("m2"));
    expect(result.current.boundaryStatus).toEqual({ m2: "loading" });
    revision.current += 1;
    await act(async () => {
      first.resolve({
        ok: true,
        value: { messages: [message("stale", 0)], nextCursor: null },
      });
    });

    expect(onStale).toHaveBeenCalledOnce();
    expect(listRoomMessagesAction).toHaveBeenCalledTimes(2);
    expect(ids()).toEqual(["m1", "m2"]);
    expect(result.current.boundaryStatus).toEqual({});
  });

  it("keeps a failed read on its row and loads again on retry", async () => {
    vi.mocked(listRoomMessagesAction)
      .mockResolvedValueOnce({
        ok: false,
        error: { code: "INTERNAL_ERROR", message: "boom" },
      } as ReadResult)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(olderPage);
    const { result, ids } = mount();

    await act(async () => result.current.loadBoundary("m2"));
    expect(result.current.boundaryStatus).toEqual({ m2: "failed" });

    await act(async () => result.current.loadBoundary("m2"));
    expect(result.current.boundaryStatus).toEqual({ m2: "failed" });

    await act(async () => result.current.loadBoundary("m2"));
    expect(ids()).toEqual(["m1", "m2"]);
    expect(result.current.boundaryStatus).toEqual({});
  });

  it("drops a page that lands after a room switch", async () => {
    const pending = Promise.withResolvers<ReadResult>();
    vi.mocked(listRoomMessagesAction).mockReturnValue(pending.promise);
    const { result, rerender, ids } = mount();

    act(() => result.current.loadBoundary("m2"));
    act(() => result.current.resetBoundaryLoads());
    rerender({ roomId: "room-2" });
    await act(async () => pending.resolve(olderPage));

    expect(ids()).toEqual(["m2"]);
    expect(result.current.boundaryStatus).toEqual({});
  });

  it("reads nothing and settles nothing for a room the reader has left", async () => {
    vi.mocked(listRoomMessagesAction).mockRejectedValue(new Error("offline"));
    const { result } = mount({ isStillSelectedRoom: () => false });

    await act(async () => result.current.loadBoundary("m2"));

    expect(listRoomMessagesAction).not.toHaveBeenCalled();
    expect(result.current.boundaryStatus).toEqual({ m2: "loading" });
  });

  it("loads nothing without a room", async () => {
    const { result, rerender } = mount();
    rerender({ roomId: null });

    act(() => result.current.loadBoundary("m2"));

    expect(listRoomMessagesAction).not.toHaveBeenCalled();
    expect(result.current.boundaryStatus).toEqual({});
  });
});
