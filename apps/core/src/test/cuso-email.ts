/**
 * Resend's inbound shapes for Cuso email tests: the `inbox.email.received`
 * webhook (ADR 0094) and `GET /emails/receiving/{id}`, as the 2026-12-11
 * spike on `cuso@sandbox.cmo.xyz` saw them. An inbox email's id is its
 * receiving email's id.
 */
export const RECEIVED_EMAIL_ID = "4ef9a417-02e9-4d39-ad75-9611e0fcc33c";
export const CUSO_INBOX_ID = "1d6d290f-2aca-4de9-86ea-e9e83c8e4964";
export const RESEND_THREAD_ID = "e0b0cc02-6c1e-4a8e-9d2b-0e1f2a3b4c5d";

export function inboxEmailReceivedEvent(
  data: Partial<Record<string, unknown>> = {},
  createdAt = new Date().toISOString(),
) {
  return {
    type: "inbox.email.received",
    created_at: createdAt,
    data: {
      source: "system",
      inbox_id: CUSO_INBOX_ID,
      thread_id: RESEND_THREAD_ID,
      email_id: RECEIVED_EMAIL_ID,
      email: {
        id: RECEIVED_EMAIL_ID,
        direction: "inbound",
        from: "Ada Lovelace <ada@acme.com>",
        to: ["cuso@sandbox.cmo.xyz"],
        subject: "Next week's posts",
      },
      ...data,
    },
  };
}

export function receivedEmail(
  overrides: Partial<Record<string, unknown>> = {},
) {
  return {
    object: "email",
    id: RECEIVED_EMAIL_ID,
    to: ["cuso@sokosumi.com"],
    from: "Ada Lovelace <ada@acme.com>",
    created_at: "2026-12-09T10:00:00.000Z",
    subject: "Next week's posts",
    bcc: null,
    cc: null,
    reply_to: null,
    received_for: ["cuso@reply.sokosumi.com"],
    html: "<p>Can you plan next week's posts?</p>",
    text: "Can you plan next week's posts?\n",
    headers: { "mime-version": "1.0" },
    message_id: "<CAF=m1@mail.gmail.com>",
    raw: {
      download_url: "https://inbound.resend.example/raw/4ef9a417?signature=x",
      expires_at: "2026-12-09T11:00:00.000Z",
    },
    attachments: [],
    authentication: { spf: "pass", dkim: "pass", dmarc: "pass" },
    ...overrides,
  };
}
