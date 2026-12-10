import type { ChatRoomMessage } from "@sokosumi/core-client";
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { sendRoomMessageAction } from "@/app/chat/actions";
import {
  type ClassicOutboundJob,
  type ClassicOutboundQueueRefs,
  type ClassicOutboundSendResult,
  clearClassicOutboundQueue,
  drainClassicOutboundQueue,
  enqueueClassicOutboundJob,
} from "@/app/chat/utils/classic-outbound-queue";
import {
  confirmOutboundMessage,
  failOutboundMessage,
  isOutboundLocalMessage,
  listJustConfirmedOutboundMessageIds,
  markOutboundMessagePending,
  OUTBOUND_SENT_TICK_MS,
  outboundLocalMessageId,
  readClientTurnId,
  removeOutboundMessage,
  shouldFlashOutboundSentCheck,
} from "@/app/chat/utils/outbound-room-message";
import {
  isOutboundSentTickActive,
  markOutboundSentTick,
} from "@/app/chat/utils/outbound-sent-tick";
import { useLatestRef } from "@/hooks/effects/use-latest-ref";
import { useRoomsClientClassicOutboundCleanup } from "@/hooks/effects/use-rooms-client-classic-outbound-cleanup";
import { useScheduledTimeoutMap } from "@/hooks/effects/use-scheduled-timeout";

type SetMessages = Dispatch<SetStateAction<ChatRoomMessage[]>>;

interface RoomClassicOutboundOptions {
  selectedRoomId: string | null;
  isStillSelectedRoom: (roomId: string) => boolean;
  threadParentMessageIdRef: RefObject<string | null>;
  threadMessages: ChatRoomMessage[];
  setMessages: SetMessages;
  setThreadMessages: SetMessages;
  updateParentThreadPreview: (
    parentMessageId: string,
    reply: ChatRoomMessage,
  ) => void;
  /** Shown when the send action fails without a message, or throws. */
  failureMessage: string;
}

function createQueueRefs(): ClassicOutboundQueueRefs {
  return {
    queueRef: { current: [] },
    jobsRef: { current: new Map() },
    runningRef: { current: false },
  };
}

function forEachSlowOutboundConfirmation(
  previous: ChatRoomMessage[],
  next: ChatRoomMessage[],
  onConfirmed: (messageId: string, turnId: string) => void,
) {
  for (const messageId of listJustConfirmedOutboundMessageIds(previous, next)) {
    const row = next.find((message) => message.id === messageId);
    const turnId = row != null ? readClientTurnId(row) : null;
    if (turnId == null) continue;
    const pendingShell = previous.find(
      (message) => message.id === outboundLocalMessageId(turnId),
    );
    if (pendingShell && shouldFlashOutboundSentCheck(pendingShell.createdAt)) {
      onConfirmed(messageId, turnId);
    }
  }
}

/**
 * Classic POST sends for the room view: a pending shell per send, one
 * single-flight queue per composer (channel vs thread) and the check that
 * flashes when a slow send confirms. Jobs never outlive their room or thread
 * (ADR-0004: no outbox across navigation).
 */
export function useRoomClassicOutbound({
  selectedRoomId,
  isStillSelectedRoom,
  threadParentMessageIdRef,
  threadMessages,
  setMessages,
  setThreadMessages,
  updateParentThreadPreview,
  failureMessage,
}: RoomClassicOutboundOptions) {
  const channelRefs = useRef(createQueueRefs()).current;
  const threadRefs = useRef(createQueueRefs()).current;
  const committedThreadMessages = useLatestRef(threadMessages);
  /** Server message ids briefly showing a check in the timestamp slot. */
  const [outboundSentTickIds, setOutboundSentTickIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const outboundSentTickTimeouts = useScheduledTimeoutMap<string>();

  // Drop classic outbound jobs when leaving a room — shells are wiped and
  // Retry UI is gone (ADR-0004: no outbox across navigation).
  useRoomsClientClassicOutboundCleanup(selectedRoomId, channelRefs, threadRefs);

  function flashOutboundSentTick(
    messageId: string,
    clientTurnId?: string | null,
  ) {
    // Sync registry first — first settled paint must see the check even if
    // the React tick setState commits a frame later (or not at all yet).
    markOutboundSentTick([messageId, clientTurnId]);
    setOutboundSentTickIds((prev) => {
      const next = new Set(prev);
      next.add(messageId);
      return next;
    });
    outboundSentTickTimeouts.schedule(
      messageId,
      () => {
        setOutboundSentTickIds((prev) => {
          if (!prev.has(messageId)) {
            return prev;
          }
          const next = new Set(prev);
          next.delete(messageId);
          return next;
        });
      },
      OUTBOUND_SENT_TICK_MS,
    );
  }

  /**
   * Apply a message list update and arm sent ticks only for **slow-path**
   * pending→server swaps (spinner delay already elapsed). Fast confirms
   * skip spinner and check. Marks the sync registry inside the messages
   * updater so the first paint after a slow confirm cannot skip the check.
   */
  function applyMessagesFlashingOutboundConfirms(
    setRows: SetMessages,
    computeNext: (current: ChatRoomMessage[]) => ChatRoomMessage[],
  ) {
    let slowPathConfirmed: { messageId: string; turnId: string | null }[] = [];
    setRows((current) => {
      const next = computeNext(current);
      slowPathConfirmed = [];
      forEachSlowOutboundConfirmation(current, next, (messageId, turnId) => {
        markOutboundSentTick([messageId, turnId]);
        slowPathConfirmed.push({ messageId, turnId });
      });
      return next;
    });
    for (const { messageId, turnId } of slowPathConfirmed) {
      flashOutboundSentTick(messageId, turnId);
    }
  }

  function applyThreadMessagesFlashingOutboundConfirms(
    computeNext: (current: ChatRoomMessage[]) => ChatRoomMessage[],
  ) {
    // Only a shell that reached the UI can have shown a spinner. Arm its tick
    // before dispatch, where React may replay the pure message update.
    const previous = committedThreadMessages.current;
    if (previous.some(isOutboundLocalMessage)) {
      forEachSlowOutboundConfirmation(
        previous,
        computeNext(previous),
        (messageId, turnId) => {
          if (!isOutboundSentTickActive(messageId, turnId)) {
            flashOutboundSentTick(messageId, turnId);
          }
        },
      );
    }
    setThreadMessages(computeNext);
  }

  function isThreadShellVisible(job: ClassicOutboundJob): boolean {
    return (
      isStillSelectedRoom(job.roomId) &&
      job.parentMessageId != null &&
      threadParentMessageIdRef.current === job.parentMessageId
    );
  }

  function handleChannelOutboundFailure(
    job: ClassicOutboundJob,
    errorMessage: string,
  ) {
    if (isStillSelectedRoom(job.roomId)) {
      setMessages((current) =>
        failOutboundMessage(current, job.clientMessageId, errorMessage),
      );
      return;
    }
    toast.error(errorMessage);
    channelRefs.jobsRef.current.delete(job.clientMessageId);
  }

  function handleThreadOutboundFailure(
    job: ClassicOutboundJob,
    errorMessage: string,
  ) {
    if (isThreadShellVisible(job)) {
      setThreadMessages((current) =>
        failOutboundMessage(current, job.clientMessageId, errorMessage),
      );
      return;
    }
    toast.error(errorMessage);
    threadRefs.jobsRef.current.delete(job.clientMessageId);
  }

  async function sendClassicOutboundJob(
    job: ClassicOutboundJob,
  ): Promise<ClassicOutboundSendResult> {
    const result = await sendRoomMessageAction(
      job.roomId,
      job.content,
      job.mentionedCoworkerIds,
      {
        mentionedUserIds: job.mentionedUserIds,
        mentionedSokoBotIds: job.mentionedSokoBotIds,
        parentMessageId: job.parentMessageId,
        quote: job.quote,
        clientMessageId: job.clientMessageId,
        skillIds: job.skillIds,
      },
    );
    if (!result.ok) {
      return {
        ok: false,
        error: { message: result.error.message ?? failureMessage },
      };
    }
    return { ok: true, value: result.value };
  }

  async function drainChannelQueue() {
    await drainClassicOutboundQueue({
      refs: channelRefs,
      unknownFailureMessage: failureMessage,
      send: sendClassicOutboundJob,
      onFailure: handleChannelOutboundFailure,
      onSuccess: (job, confirmed) => {
        if (isStillSelectedRoom(job.roomId)) {
          // Slow-path check only (spinner delay already elapsed); fast path
          // settles to wall-clock with no check.
          applyMessagesFlashingOutboundConfirms(setMessages, (current) =>
            confirmOutboundMessage(current, confirmed, job.clientMessageId),
          );
        }
      },
    });
  }

  async function drainThreadQueue() {
    await drainClassicOutboundQueue({
      refs: threadRefs,
      unknownFailureMessage: failureMessage,
      send: sendClassicOutboundJob,
      onFailure: handleThreadOutboundFailure,
      onSuccess: (job, confirmed) => {
        if (!isStillSelectedRoom(job.roomId) || job.parentMessageId == null) {
          return;
        }
        if (isThreadShellVisible(job)) {
          applyThreadMessagesFlashingOutboundConfirms((current) =>
            confirmOutboundMessage(current, confirmed, job.clientMessageId),
          );
        }
        updateParentThreadPreview(job.parentMessageId, confirmed);
      },
    });
  }

  function enqueueChannelJob(job: ClassicOutboundJob) {
    enqueueClassicOutboundJob(channelRefs, job, () => {
      void drainChannelQueue();
    });
  }

  function enqueueThreadJob(job: ClassicOutboundJob) {
    enqueueClassicOutboundJob(threadRefs, job, () => {
      void drainThreadQueue();
    });
  }

  /** Requeue a failed shell under the same client message id. */
  function retryOutbound(message: ChatRoomMessage) {
    const clientTurnId = readClientTurnId(message);
    if (!clientTurnId) {
      return;
    }
    const isThread = message.parentMessageId != null;
    const job = (isThread ? threadRefs : channelRefs).jobsRef.current.get(
      clientTurnId,
    );
    if (!job) {
      return;
    }
    if (isThread) {
      setThreadMessages((current) =>
        markOutboundMessagePending(current, clientTurnId),
      );
      enqueueThreadJob(job);
      return;
    }
    setMessages((current) => markOutboundMessagePending(current, clientTurnId));
    enqueueChannelJob(job);
  }

  function removeOutbound(message: ChatRoomMessage) {
    const clientTurnId = readClientTurnId(message);
    if (!clientTurnId) {
      return;
    }
    const isThread = message.parentMessageId != null;
    const refs = isThread ? threadRefs : channelRefs;
    refs.jobsRef.current.delete(clientTurnId);
    refs.queueRef.current = refs.queueRef.current.filter(
      (id) => id !== clientTurnId,
    );
    (isThread ? setThreadMessages : setMessages)((current) =>
      removeOutboundMessage(current, clientTurnId),
    );
  }

  /** The thread's reply shells are being wiped; drop their jobs with them. */
  function clearThreadOutbound() {
    clearClassicOutboundQueue(threadRefs);
  }

  return {
    outboundSentTickIds,
    applyMessagesFlashingOutboundConfirms,
    applyThreadMessagesFlashingOutboundConfirms,
    enqueueChannelJob,
    enqueueThreadJob,
    retryOutbound,
    removeOutbound,
    clearThreadOutbound,
  };
}
