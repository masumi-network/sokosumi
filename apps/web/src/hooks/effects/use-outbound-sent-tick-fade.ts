"use client";

import { useEffect, useState } from "react";
import { OUTBOUND_SENT_TICK_MS } from "@/app/chat/utils/outbound-room-message";

/**
 * Starts fading the outbound "sent" checkmark halfway through
 * `OUTBOUND_SENT_TICK_MS` while `showSentTick` is active.
 */
export function useOutboundSentTickFade(
  showSentTick: boolean,
  createdAt: Date | string,
): boolean {
  const [sentFading, setSentFading] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies(createdAt): A new timestamp value or Date reference restarts the fade timer while the tick is visible.
  useEffect(() => {
    if (!showSentTick) {
      setSentFading(false);
      return;
    }
    setSentFading(false);
    const fadeAt = window.setTimeout(() => {
      setSentFading(true);
    }, OUTBOUND_SENT_TICK_MS / 2);
    return () => {
      window.clearTimeout(fadeAt);
    };
  }, [showSentTick, createdAt]);

  return sentFading;
}
