import type { EnvConfig } from "@/config/env";

export interface CusoEmailConfig {
  webhookSecret: string;
  /** Cuso's inbox address, which members write to. */
  fromAddress: string;
  /** Cuso's Resend Inbox (ADR 0094). */
  inboxId: string;
}

/**
 * The email channel's settings, or null while it is off. `CUSO_EMAIL_FROM`
 * is the launch switch: the other two are set ahead of it (SOKD-699).
 */
export function cusoEmailConfig(
  env: Pick<
    EnvConfig,
    "RESEND_INBOUND_WEBHOOK_SECRET" | "CUSO_EMAIL_FROM" | "CUSO_EMAIL_INBOX_ID"
  >,
): CusoEmailConfig | null {
  const {
    RESEND_INBOUND_WEBHOOK_SECRET: webhookSecret,
    CUSO_EMAIL_FROM: fromAddress,
    CUSO_EMAIL_INBOX_ID: inboxId,
  } = env;
  if (!webhookSecret || !fromAddress || !inboxId) return null;
  return { webhookSecret, fromAddress: fromAddress.toLowerCase(), inboxId };
}
