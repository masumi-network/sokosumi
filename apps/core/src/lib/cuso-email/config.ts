import type { EnvConfig } from "@/config/env";
import { sendingDomainOf } from "@/lib/newsletter/sending-domain";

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

/**
 * Who CMO's own emails come from: sign-in codes, low credits, the month's
 * posts. Never Sokosumi (apps/cmo/AGENTS.md). Once `CUSO_EMAIL_FROM` is
 * set, `noreply@` on its domain, which Resend must verify for sending anyway;
 * until then, CMO.XYZ's name on Core's own address. Never Cuso's address itself: a reply to it reaches
 * his inbox as a message to him.
 */
export function cmoEmailFrom(
  env: Pick<EnvConfig, "CUSO_EMAIL_FROM" | "RESEND_FROM_EMAIL">,
): string {
  const address = env.CUSO_EMAIL_FROM
    ? `noreply@${sendingDomainOf(env.CUSO_EMAIL_FROM)}`
    : env.RESEND_FROM_EMAIL;
  return `CMO.XYZ <${address}>`;
}

/**
 * Who Patrick's welcome comes from: `patrick@` on Cuso's verified domain, a
 * real inbox, so a reply reaches him. Null while Cuso email is off, as there
 * is no verified CMO domain to send from.
 */
export function cmoFounderEmailFrom(
  env: Pick<EnvConfig, "CUSO_EMAIL_FROM">,
): string | null {
  if (!env.CUSO_EMAIL_FROM) return null;
  return `Patrick <patrick@${sendingDomainOf(env.CUSO_EMAIL_FROM)}>`;
}
