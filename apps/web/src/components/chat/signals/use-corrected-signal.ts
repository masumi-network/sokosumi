import type { ChatMessageSignal } from "@sokosumi/core-client";
import { useState } from "react";
import type { correctChatSignalTagAction } from "@/app/chat/signal-actions";

type CorrectionResult = Awaited<ReturnType<typeof correctChatSignalTagAction>>;

/**
 * The signal a bar shows: the message's own, or the answer to a correction
 * made here until the room's next read brings it.
 */
export function useCorrectedSignal(base: ChatMessageSignal | null) {
  // The answer, and the message's signal it answered. `ownsLoop` marks an
  // answer that closed the loop itself (a Task made here), which no older
  // read reopens.
  const [override, setOverride] = useState<{
    signal: ChatMessageSignal | null;
    from: ChatMessageSignal | null;
    ownsLoop: boolean;
  } | null>(null);
  // A correction answers for the tags. The loop comes from the message once
  // the message changed since (a newer read, or the Feed's Done).
  const signal =
    override?.signal && base && override.from !== base && !override.ownsLoop
      ? {
          ...override.signal,
          loopClosedAt: base.loopClosedAt,
          loopTaskId: base.loopTaskId,
        }
      : (override?.signal ?? base);

  /** Keeps a correction's answer. Returns false when the correction failed. */
  function answer(result: CorrectionResult, ownsLoop = false): boolean {
    if (!result.ok) return false;
    setOverride({ signal: result.value.signal ?? null, from: base, ownsLoop });
    return true;
  }

  return { signal, answer };
}
