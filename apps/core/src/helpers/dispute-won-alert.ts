import * as Sentry from "@sentry/node";

/** `warning_closed`: an inquiry that never became a chargeback. */
export function isStripeDisputeWon(status: string): boolean {
  return status === "won" || status === "warning_closed";
}

/** What a dispute took. */
export interface DisputeTaken {
  /**
   * An upper limit: a refund or another dispute of the same payment since the
   * opening counts too, because a write-off does not say what caused it.
   */
  creditsAtMost: number;
  /** What else is stopped for the order, by this dispute or another return. */
  stopped?: string[];
}

function stoppedText({ stopped = [] }: DisputeTaken): string {
  return stopped.length > 0
    ? `. Stopped for this order: ${stopped.join(" and ")}`
    : "";
}

/**
 * A dispute that ended in our favour: the money is back, but what was left of
 * its credits was written off when it opened (ADR 0068), and only an admin
 * grants them again. The fingerprint makes one Sentry issue per dispute,
 * however often the provider delivers it.
 */
export function alertDisputeWon(
  provider: "polar" | "stripe",
  disputeId: string,
  taken: DisputeTaken,
  extra: Record<string, unknown>,
): void {
  const { creditsAtMost } = taken;
  const credits =
    creditsAtMost > 0
      ? `it took at most ${creditsAtMost} credits. A refund or another dispute may account for some of them: check the ledger before granting any again`
      : "it took none of the credits granted. If the ledger shows no grant for the payment, it may have held one back: check before granting it by hand";
  Sentry.captureMessage(
    `A payment dispute was won: ${credits}${stoppedText(taken)}`,
    {
      level: "error",
      fingerprint: ["payment-dispute-won", disputeId],
      tags: { error_type: "payment_dispute_won", provider },
      extra: { disputeId, creditsTakenAtMost: creditsAtMost, ...extra },
    },
  );
}

/**
 * A Polar dispute Core took credits for without knowing whether it is already
 * won: its token lacks `disputes:read`, and Polar does not order its events.
 */
export function alertDisputeUnread(
  disputeId: string,
  taken: DisputeTaken,
  extra: Record<string, unknown>,
): void {
  const { creditsAtMost } = taken;
  Sentry.captureMessage(
    `Core could not read a payment dispute and took credits for it by its event alone. If it is already won, this was wrong and has to be undone by hand: it took ${creditsAtMost > 0 ? `at most ${creditsAtMost}` : "no"} credits${stoppedText(taken)}`,
    {
      level: "error",
      fingerprint: ["payment-dispute-unread", disputeId],
      tags: { error_type: "payment_dispute_unread", provider: "polar" },
      extra: { disputeId, creditsTakenAtMost: creditsAtMost, ...extra },
    },
  );
}
