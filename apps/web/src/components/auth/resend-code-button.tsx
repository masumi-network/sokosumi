"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { useInterval } from "@/hooks/effects/use-interval";

const COOLDOWN_SECONDS = 30;

function secondsLeft(sentAt: number, now: number): number {
  const left = Math.ceil((sentAt + COOLDOWN_SECONDS * 1000 - now) / 1000);
  return Math.min(COOLDOWN_SECONDS, Math.max(0, left));
}

interface ResendCodeButtonProps {
  /** When the current code went out, in epoch milliseconds. */
  sentAt: number;
  onResend: () => void;
  isSending: boolean;
}

/**
 * Asks for the code again, but not within 30 seconds of the last one: the
 * first email is usually still on its way, and Core allows three sends a
 * minute. The countdown is in the label, not announced each second.
 */
export function ResendCodeButton({
  sentAt,
  onResend,
  isSending,
}: ResendCodeButtonProps) {
  const t = useTranslations("Components.EmailCodeForm");
  const [now, setNow] = useState(() => Date.now());
  const left = secondsLeft(sentAt, now);
  // Synchronizes with the clock until the wait is over.
  useInterval(() => setNow(Date.now()), left > 0 ? 1_000 : null, {
    resetKey: sentAt,
  });

  return (
    <button
      type="button"
      className="text-muted-foreground inline-flex min-h-6 items-center hover:text-foreground disabled:hover:text-muted-foreground focus-visible:ring-ring rounded-sm text-sm font-medium underline underline-offset-4 outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:no-underline"
      disabled={left > 0 || isSending}
      onClick={onResend}
    >
      {left > 0 ? t("resendIn", { seconds: left }) : t("resend")}
    </button>
  );
}
