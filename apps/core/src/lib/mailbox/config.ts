import type { EnvConfig } from "@/config/env";

/** Mailboxes a Workspace may have, closing and provisioning ones included (spec Q3). */
export const MAILBOXES_PER_WORKSPACE = 3;

export const MAILBOX_STATE = {
  PROVISIONING: "PROVISIONING",
  ACTIVE: "ACTIVE",
  CLOSING: "CLOSING",
  CLOSED: "CLOSED",
} as const;

export const MAILBOX_ACCESS = ["read", "reply"] as const;
export type MailboxAccess = (typeof MAILBOX_ACCESS)[number];

/** Stored verdicts. They only feed the thread caution; no response shows one. */
export const MAILBOX_SENDER_CHECKS = [
  "verified",
  "unverified",
  "mismatch",
  "unchecked",
] as const;
export type MailboxSenderCheck = (typeof MAILBOX_SENDER_CHECKS)[number];

/**
 * Addresses no Mailbox may take (spec T5). Only an operator registration (the
 * script or `/v1/admin/mailboxes`) may pass one, with a stated reason, and
 * never Cuso's (spec T6a).
 */
export const RESERVED_MAILBOX_LOCAL_PARTS: ReadonlySet<string> = new Set([
  "cuso",
  "noreply",
  "patrick",
  "postmaster",
  "abuse",
  "admin",
  "support",
  "billing",
  "security",
  "hostmaster",
  "webmaster",
  "dmarc",
  "mailer-daemon",
  "info",
  "hello",
  "team",
  "cmo",
  "sokosumi",
]);

export interface MailboxGate {
  domain: string;
  allowlist: readonly string[];
}

/**
 * The Mailbox gate, or null while it is closed: both env vars must be set
 * and the allowlist non-empty (ADR 0098). Closed means every Mailbox route
 * answers as if the feature did not exist.
 */
export function mailboxGate(
  env: Pick<EnvConfig, "MAILBOX_ALLOWLIST" | "MAILBOX_DOMAIN">,
): MailboxGate | null {
  if (!env.MAILBOX_DOMAIN || env.MAILBOX_ALLOWLIST.length === 0) return null;
  return { domain: env.MAILBOX_DOMAIN, allowlist: env.MAILBOX_ALLOWLIST };
}

/** A Mailbox serves and receives only while this holds (spec T13). */
export const LIVE_MAILBOX_WHERE = {
  state: MAILBOX_STATE.ACTIVE,
  workspaceId: { not: null },
} as const;
