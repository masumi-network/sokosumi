import * as Sentry from "@sentry/node";

/** `warning_closed`: an inquiry that never became a chargeback. */
export function isStripeDisputeWon(status: string): boolean {
  return status === "won" || status === "warning_closed";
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
  taken: {
    credits: number;
    /** What else ended when the dispute opened and stays ended. */
    alsoStopped?: string[];
  },
  extra: Record<string, unknown>,
): void {
  const { alsoStopped = [], credits } = taken;
  Sentry.captureMessage(
    [
      "A payment dispute was won:",
      credits > 0
        ? `${credits} credits were taken for it, grant them again by hand`
        : "no credits were taken for it",
      ...(alsoStopped.length > 0
        ? [`and it also stopped ${alsoStopped.join(" and ")}`]
        : []),
    ].join(" "),
    {
      level: "error",
      fingerprint: ["payment-dispute-won", disputeId],
      tags: { error_type: "payment_dispute_won", provider },
      extra: { disputeId, creditsTaken: credits, ...extra },
    },
  );
}
