import * as Sentry from "@sentry/node";

/**
 * A dispute that ended in our favour: the money is back, but its credits were
 * written off when it opened (ADR 0068), and only an admin grants them again.
 * The fingerprint makes one Sentry issue per dispute, however often the
 * provider delivers it.
 */
export function alertDisputeWon(
  provider: "polar" | "stripe",
  disputeId: string,
  extra: Record<string, unknown>,
): void {
  Sentry.captureMessage(
    "A payment dispute was won: grant the credits again by hand",
    {
      level: "error",
      fingerprint: ["payment-dispute-won", disputeId],
      tags: { error_type: "payment_dispute_won", provider },
      extra: { disputeId, ...extra },
    },
  );
}
