/**
 * Resend's inbound shapes for Cuso email tests, from the `email.received`
 * webhook and `GET /emails/receiving/{id}` docs. Not yet checked against live
 * mail (SOKD-699): `authentication` is documented but not typed by
 * resend@6.40.1.
 */
export const RECEIVED_EMAIL_ID = "4ef9a417-02e9-4d39-ad75-9611e0fcc33c";

export function receivedEmailEvent(
  data: Partial<Record<string, unknown>> = {},
) {
  return {
    type: "email.received",
    created_at: "2026-12-09T10:00:01.000Z",
    data: {
      email_id: RECEIVED_EMAIL_ID,
      created_at: "2026-12-09T10:00:00.000Z",
      from: "Ada Lovelace <ada@acme.com>",
      to: ["cuso@reply.sokosumi.com"],
      bcc: [],
      cc: [],
      received_for: ["cuso@reply.sokosumi.com"],
      message_id: "<CAF=m1@mail.gmail.com>",
      subject: "Next week's posts",
      attachments: [],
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
