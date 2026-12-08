import type { ChatRoomMessage } from "@sokosumi/core-client";
import { act, render } from "@testing-library/react";
import { Activity, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendRoomMessageAction } from "@/app/chat/actions";
import {
  createPendingRoomMessage,
  OUTBOUND_PENDING_SPINNER_DELAY_MS,
  OUTBOUND_SENT_TICK_MS,
  outboundLocalMessageId,
  readClientTurnId,
  readOutboundDeliveryStatus,
} from "@/app/chat/utils/outbound-room-message";
import { isOutboundSentTickActive } from "@/app/chat/utils/outbound-sent-tick";
import { useRoomClassicOutbound } from "./use-room-classic-outbound";

vi.mock("@/app/chat/actions", () => ({
  sendRoomMessageAction: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

type SendResult = Awaited<ReturnType<typeof sendRoomMessageAction>>;

const ROOM_ID = "room-1";
const PARENT_ID = "parent-1";

function serverRow(id: string, parentMessageId: string | null = null) {
  return {
    id,
    roomId: ROOM_ID,
    parentMessageId,
    content: `server ${id}`,
    createdAt: new Date("2026-08-01T00:00:00.000Z"),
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
  } satisfies ChatRoomMessage;
}

function deferSend() {
  const deferred = Promise.withResolvers<SendResult>();
  vi.mocked(sendRoomMessageAction).mockReturnValueOnce(deferred.promise);
  return deferred;
}

interface Harness {
  outbound: ReturnType<typeof useRoomClassicOutbound>;
  messages: ChatRoomMessage[];
  threadMessages: ChatRoomMessage[];
  setThreadMessages: (rows: ChatRoomMessage[]) => void;
  sendChannel: (clientMessageId: string) => void;
  sendThread: (clientMessageId: string) => void;
}

function setup() {
  const harness = {} as Harness;
  const updateParentThreadPreview = vi.fn();

  function Probe({
    roomId,
    threadParentId,
  }: {
    roomId: string;
    threadParentId: string | null;
  }) {
    const [messages, setMessages] = useState<ChatRoomMessage[]>([]);
    const [threadMessages, setThreadMessages] = useState<ChatRoomMessage[]>([]);
    const selectedRoomIdRef = useRef(roomId);
    selectedRoomIdRef.current = roomId;
    const threadParentMessageIdRef = useRef(threadParentId);
    threadParentMessageIdRef.current = threadParentId;
    harness.outbound = useRoomClassicOutbound({
      selectedRoomId: roomId,
      isStillSelectedRoom: (id) => selectedRoomIdRef.current === id,
      threadParentMessageIdRef,
      threadMessages,
      setMessages,
      setThreadMessages,
      updateParentThreadPreview,
      failureMessage: "Send failed",
    });
    harness.messages = messages;
    harness.threadMessages = threadMessages;
    harness.setThreadMessages = setThreadMessages;
    // The real view appends the shell in the same handler that enqueues.
    harness.sendChannel = (clientMessageId: string) => {
      setMessages((current) => [...current, shell(clientMessageId)]);
      harness.outbound.enqueueChannelJob(job(clientMessageId));
    };
    harness.sendThread = (clientMessageId: string) => {
      setThreadMessages((current) => [
        ...current,
        shell(clientMessageId, PARENT_ID),
      ]);
      harness.outbound.enqueueThreadJob(job(clientMessageId, PARENT_ID));
    };
    return null;
  }

  function ui(mode: "visible" | "hidden", threadParentId: string | null) {
    return (
      <Activity mode={mode}>
        <Probe roomId={ROOM_ID} threadParentId={threadParentId} />
      </Activity>
    );
  }

  const view = render(ui("visible", PARENT_ID));
  return {
    harness,
    updateParentThreadPreview,
    rerender: (mode: "visible" | "hidden", threadParentId: string | null) =>
      view.rerender(ui(mode, threadParentId)),
  };
}

function shell(clientMessageId: string, parentMessageId?: string) {
  return createPendingRoomMessage({
    clientTurnId: clientMessageId,
    roomId: ROOM_ID,
    content: `local ${clientMessageId}`,
    parentMessageId,
    senderUser: {
      id: "user-1",
      name: "Ada",
      email: "ada@example.com",
      image: null,
      presence: "online",
    },
  });
}

function job(clientMessageId: string, parentMessageId?: string) {
  return {
    roomId: ROOM_ID,
    content: `local ${clientMessageId}`,
    mentionedCoworkerIds: [],
    mentionedSokoBotIds: [],
    mentionedUserIds: [],
    clientMessageId,
    parentMessageId,
  };
}

function sentClientIds(): unknown[] {
  return vi
    .mocked(sendRoomMessageAction)
    .mock.calls.map((call) => call[3]?.clientMessageId);
}

describe("useRoomClassicOutbound", () => {
  beforeEach(() => {
    vi.mocked(sendRoomMessageAction).mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("replaces the pending shell with the confirmed server row in place", async () => {
    const sent = deferSend();
    vi.mocked(sendRoomMessageAction).mockReturnValue(new Promise(() => {}));
    const { harness } = setup();
    act(() => {
      harness.sendChannel("turn-1");
      harness.sendChannel("turn-2");
    });
    expect(harness.messages.map((row) => row.id)).toEqual([
      outboundLocalMessageId("turn-1"),
      outboundLocalMessageId("turn-2"),
    ]);

    await act(async () => sent.resolve({ ok: true, value: serverRow("m-1") }));

    expect(harness.messages.map((row) => row.id)).toEqual([
      "m-1",
      outboundLocalMessageId("turn-2"),
    ]);
    expect(readClientTurnId(harness.messages[0]!)).toBe("turn-1");
  });

  it("runs the channel and thread queues independently", async () => {
    vi.useFakeTimers();
    const channelSent = deferSend();
    const threadSent = deferSend();
    const { harness, updateParentThreadPreview } = setup();
    act(() => {
      harness.sendChannel("channel-1");
      harness.sendChannel("channel-2");
      harness.sendThread("thread-1");
    });
    // One request in flight per composer; the second channel send waits.
    expect(sentClientIds()).toEqual(["channel-1", "thread-1"]);
    await act(async () =>
      vi.advanceTimersByTime(OUTBOUND_PENDING_SPINNER_DELAY_MS),
    );

    await act(async () =>
      threadSent.resolve({ ok: true, value: serverRow("r-1", PARENT_ID) }),
    );
    expect(harness.threadMessages.map((row) => row.id)).toEqual(["r-1"]);
    expect(harness.outbound.outboundSentTickIds.has("r-1")).toBe(true);
    expect(isOutboundSentTickActive("r-1")).toBe(true);
    expect(updateParentThreadPreview).toHaveBeenCalledWith(
      PARENT_ID,
      expect.objectContaining({ id: "r-1" }),
    );
    expect(harness.messages.map((row) => row.id)).toEqual([
      outboundLocalMessageId("channel-1"),
      outboundLocalMessageId("channel-2"),
    ]);

    vi.mocked(sendRoomMessageAction).mockReturnValue(new Promise(() => {}));
    await act(async () =>
      channelSent.resolve({ ok: true, value: serverRow("m-1") }),
    );
    expect(sentClientIds()).toEqual(["channel-1", "thread-1", "channel-2"]);

    await act(async () => vi.advanceTimersByTime(OUTBOUND_SENT_TICK_MS));
    expect(harness.outbound.outboundSentTickIds.has("r-1")).toBe(false);
  });

  it("fails a send after the timeout and retries it with the same client id", async () => {
    vi.useFakeTimers();
    vi.mocked(sendRoomMessageAction).mockReturnValue(new Promise(() => {}));
    const { harness } = setup();
    act(() => harness.sendChannel("turn-1"));

    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(readOutboundDeliveryStatus(harness.messages[0]!)).toBe("failed");

    act(() => harness.outbound.retryOutbound(harness.messages[0]!));
    expect(readOutboundDeliveryStatus(harness.messages[0]!)).toBe("pending");
    expect(sentClientIds()).toEqual(["turn-1", "turn-1"]);
  });

  it("drops channel and thread jobs when the room view hides mid-send", async () => {
    const channelSent = deferSend();
    const threadSent = deferSend();
    const { harness, rerender, updateParentThreadPreview } = setup();
    act(() => {
      harness.sendChannel("channel-1");
      harness.sendChannel("channel-2");
      harness.sendThread("thread-1");
      harness.sendThread("thread-2");
    });

    rerender("hidden", PARENT_ID);
    await act(async () => {
      channelSent.resolve({ ok: true, value: serverRow("m-1") });
      threadSent.resolve({ ok: true, value: serverRow("r-1", PARENT_ID) });
    });
    rerender("visible", PARENT_ID);

    // No outbox: queued sends never go out, late confirms are not applied,
    // and the dropped jobs can no longer be retried.
    expect(sentClientIds()).toEqual(["channel-1", "thread-1"]);
    expect(harness.messages[0]?.id).toBe(outboundLocalMessageId("channel-1"));
    expect(harness.threadMessages[0]?.id).toBe(
      outboundLocalMessageId("thread-1"),
    );
    expect(updateParentThreadPreview).not.toHaveBeenCalled();
    act(() => harness.outbound.retryOutbound(harness.messages[1]!));
    expect(sentClientIds()).toHaveLength(2);
  });

  it("drops thread jobs when the thread closes mid-send and keeps the channel queue", async () => {
    const threadSent = deferSend();
    const channelSent = deferSend();
    const { harness, rerender, updateParentThreadPreview } = setup();
    act(() => {
      harness.sendThread("thread-1");
      harness.sendThread("thread-2");
      harness.sendChannel("channel-1");
    });

    act(() => {
      harness.outbound.clearThreadOutbound();
      harness.setThreadMessages([]);
    });
    rerender("visible", null);
    await act(async () => {
      threadSent.resolve({ ok: true, value: serverRow("r-1", PARENT_ID) });
      channelSent.resolve({ ok: true, value: serverRow("m-1") });
    });

    expect(sentClientIds()).toEqual(["thread-1", "channel-1"]);
    expect(harness.threadMessages).toEqual([]);
    expect(updateParentThreadPreview).not.toHaveBeenCalled();
    expect(harness.messages.map((row) => row.id)).toEqual(["m-1"]);
  });
});
