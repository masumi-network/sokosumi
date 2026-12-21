import { beforeEach, describe, expect, it, vi } from "vitest";

import { shouldSuppressSentryForExternalError } from "@/lib/external-service-errors";
import { RECEIVED_EMAIL_ID, receivedEmail } from "@/test/cuso-email";

const {
  inboxReplyMock,
  inboxDraftCreateMock,
  inboxDraftSendMock,
  inboxThreadEmailsListMock,
  emailsSendMock,
  emailsCancelMock,
  receivingGetMock,
  receivingAttachmentsListMock,
  receivingAttachmentGetMock,
  streamFetchMock,
  batchSendMock,
  resendConstructorMock,
} = vi.hoisted(() => ({
  receivingAttachmentGetMock: vi.fn(),
  streamFetchMock: vi.fn(),
  emailsSendMock: vi.fn(),
  emailsCancelMock: vi.fn(),
  receivingGetMock: vi.fn(),
  receivingAttachmentsListMock: vi.fn(),
  batchSendMock: vi.fn(),
  resendConstructorMock: vi.fn(),
  inboxReplyMock: vi.fn(),
  inboxDraftCreateMock: vi.fn(),
  inboxDraftSendMock: vi.fn(),
  inboxThreadEmailsListMock: vi.fn(),
}));

vi.mock("resend", () => ({
  Resend: function Resend(...args: unknown[]) {
    resendConstructorMock(...args);
    return {
      emails: {
        send: (...sendArgs: unknown[]) => emailsSendMock(...sendArgs),
        cancel: (...cancelArgs: unknown[]) => emailsCancelMock(...cancelArgs),
        receiving: {
          get: (...getArgs: unknown[]) => receivingGetMock(...getArgs),
          attachments: {
            list: (...listArgs: unknown[]) =>
              receivingAttachmentsListMock(...listArgs),
            get: (...getArgs: unknown[]) =>
              receivingAttachmentGetMock(...getArgs),
          },
        },
      },
      batch: {
        send: (...sendArgs: unknown[]) => batchSendMock(...sendArgs),
      },
      inboxes: {
        threads: {
          emails: {
            reply: (...args: unknown[]) => inboxReplyMock(...args),
            list: (...args: unknown[]) => inboxThreadEmailsListMock(...args),
          },
        },
        drafts: {
          create: (...args: unknown[]) => inboxDraftCreateMock(...args),
          send: (...args: unknown[]) => inboxDraftSendMock(...args),
        },
      },
    };
  },
}));

vi.mock("@sokosumi/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/net")>()),
  ssrfSafeStreamFetch: streamFetchMock,
}));

vi.mock("@/config/env", () => ({
  getEnv: () => ({
    RESEND_API_KEY: "re_test_key",
    RESEND_FROM_EMAIL: "no-reply@example.com",
  }),
}));

describe("sendEmail", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("sends as Sokosumi from RESEND_FROM_EMAIL with category tags and returns id", async () => {
    emailsSendMock.mockResolvedValue({
      data: { id: "email_123" },
      error: null,
    });

    const { sendEmail } = await import("./email.client");

    await expect(
      sendEmail({
        to: "user@example.com",
        subject: "Hello",
        html: "<p>Hi</p>",
        tag: "reset-password",
      }),
    ).resolves.toEqual({ id: "email_123" });

    expect(resendConstructorMock).toHaveBeenCalledWith("re_test_key");
    expect(emailsSendMock).toHaveBeenCalledWith({
      from: "Sokosumi <no-reply@example.com>",
      to: "user@example.com",
      subject: "Hello",
      html: "<p>Hi</p>",
      tags: [{ name: "category", value: "reset-password" }],
    });
  });

  it("passes bcc through to Resend", async () => {
    emailsSendMock.mockResolvedValue({
      data: { id: "email_bcc" },
      error: null,
    });

    const { sendEmail } = await import("./email.client");

    await sendEmail({
      to: ["author@example.com"],
      bcc: ["ops@example.com"],
      subject: "Failure",
      html: "<p>Failed</p>",
      tag: "job-failure-notification",
    });

    expect(emailsSendMock).toHaveBeenCalledWith({
      from: "Sokosumi <no-reply@example.com>",
      to: ["author@example.com"],
      bcc: ["ops@example.com"],
      subject: "Failure",
      html: "<p>Failed</p>",
      tags: [{ name: "category", value: "job-failure-notification" }],
    });
  });

  it("keeps a caller's own from unchanged", async () => {
    emailsSendMock.mockResolvedValue({
      data: { id: "email_from" },
      error: null,
    });

    const { sendEmail } = await import("./email.client");

    await sendEmail({
      from: "Brand <news@example.com>",
      to: "reader@example.com",
      subject: "News",
      html: "<p>News</p>",
      tag: "newsletter",
    });

    expect(emailsSendMock).toHaveBeenCalledWith(
      expect.objectContaining({ from: "Brand <news@example.com>" }),
    );
  });

  it("throws ErrorResponse fields when Resend returns an API error", async () => {
    emailsSendMock.mockResolvedValue({
      data: null,
      error: {
        message: "Invalid API key",
        name: "invalid_api_key",
        statusCode: 401,
      },
    });

    const { sendEmail } = await import("./email.client");

    await expect(
      sendEmail({
        to: "user@example.com",
        subject: "Hello",
        html: "<p>Hi</p>",
        tag: "email-code",
      }),
    ).rejects.toMatchObject({
      message: "Invalid API key",
      name: "invalid_api_key",
      statusCode: 401,
    });
  });

  it("throws a transient-classified error for Resend unresolved fetch", async () => {
    emailsSendMock.mockResolvedValue({
      data: null,
      error: {
        name: "application_error",
        statusCode: null,
        message: "Unable to fetch data. The request could not be resolved.",
      },
    });

    const { sendEmail } = await import("./email.client");

    try {
      await sendEmail({
        to: "user@example.com",
        subject: "Hello",
        html: "<p>Hi</p>",
        tag: "reset-password",
      });
      expect.unreachable("sendEmail should have thrown");
    } catch (error) {
      expect(error).toMatchObject({
        message: "Unable to fetch data. The request could not be resolved.",
        name: "application_error",
        statusCode: null,
      });
      expect(shouldSuppressSentryForExternalError(error)).toBe(true);
    }
  });

  it("throws when Resend returns no id", async () => {
    emailsSendMock.mockResolvedValue({
      data: {},
      error: null,
    });

    const { sendEmail } = await import("./email.client");

    await expect(
      sendEmail({
        to: "user@example.com",
        subject: "Hello",
        html: "<p>Hi</p>",
        tag: "reset-password",
      }),
    ).rejects.toThrow("Resend email send returned no id");
  });
});

describe("eval-world email", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  const email = (to: string) => ({
    to,
    subject: "Task done",
    html: "<p>Done</p>",
    tag: "notification",
  });

  it("outside an eval lane, sends ordinary customer mail unchanged, whatever the address looks like (Codex)", async () => {
    emailsSendMock.mockResolvedValue({ data: { id: "email_1" }, error: null });
    emailsCancelMock.mockResolvedValue({ error: null });
    batchSendMock.mockResolvedValue({
      data: { data: [{ id: "email_2" }, { id: "email_3" }] },
      error: null,
    });
    const { sendEmail, sendEmails, cancelEmail } = await import(
      "./email.client"
    );
    // A real customer whose address happens to look like a lane member's.
    await expect(
      sendEmail(email("evals+lane3@customer.example")),
    ).resolves.toEqual({ id: "email_1" });
    await expect(
      sendEmails([email("buyer@customer.example"), email("evals+lane1@x.io")]),
    ).resolves.toEqual([{ id: "email_2" }, { id: "email_3" }]);
    await cancelEmail("email_1");
    expect(emailsSendMock).toHaveBeenCalledTimes(1);
    expect(batchSendMock).toHaveBeenCalledTimes(1);
    expect(emailsCancelMock).toHaveBeenCalledWith("email_1");
  });

  it("reuses the simulated receipt for an explicitly keyed retry", async () => {
    const { sendEmail } = await import("./email.client");
    const { runInEvalWorld } = await import("@/lib/evals/eval-world-context");
    await runInEvalWorld("ws-eval", async () => {
      const first = {
        ...email("member@example.org"),
        idempotencyKey: "delivery-1",
      };
      const receipt = await sendEmail(first);
      expect(await sendEmail({ ...first, subject: "Re-rendered" })).toEqual(
        receipt,
      );
      expect(
        await sendEmail({ ...first, idempotencyKey: "delivery-2" }),
      ).not.toEqual(receipt);
    });
    expect(resendConstructorMock).not.toHaveBeenCalled();
  });

  it("during a registered eval lane's turn, hands nothing to Resend", async () => {
    const { runInEvalWorld } = await import("@/lib/evals/eval-world-context");
    const { sendEmail, sendEmails, cancelEmail } = await import(
      "./email.client"
    );
    const [one, batch] = await runInEvalWorld("ws-eval", async () => {
      const sent = await sendEmail(email("real@example.com"));
      await cancelEmail(sent.id);
      return [
        sent,
        await sendEmails([email("a@example.com"), email("b@example.com")]),
      ] as const;
    });
    expect(one.id).toMatch(/^eval-email-[0-9a-f]{16}$/);
    expect(batch.map((item) => item.id)).toEqual([
      expect.stringMatching(/^eval-email-/),
      expect.stringMatching(/^eval-email-/),
    ]);
    expect(emailsSendMock).not.toHaveBeenCalled();
    expect(batchSendMock).not.toHaveBeenCalled();
    expect(emailsCancelMock).not.toHaveBeenCalled();
  });
});

describe("sendEmails", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("returns empty without calling Resend when given no emails", async () => {
    const { sendEmails } = await import("./email.client");

    await expect(sendEmails([])).resolves.toEqual([]);
    expect(batchSendMock).not.toHaveBeenCalled();
    expect(emailsSendMock).not.toHaveBeenCalled();
  });

  it("sends one batch with category tags and returns ids in order", async () => {
    batchSendMock.mockResolvedValue({
      data: { data: [{ id: "email_1" }, { id: "email_2" }] },
      error: null,
    });

    const { sendEmails } = await import("./email.client");

    await expect(
      sendEmails([
        {
          to: "a@example.com",
          subject: "A",
          html: "<p>A</p>",
          tag: "job-final-status",
        },
        {
          to: "b@example.com",
          subject: "B",
          html: "<p>B</p>",
          tag: "job-input-required",
        },
      ]),
    ).resolves.toEqual([{ id: "email_1" }, { id: "email_2" }]);

    expect(batchSendMock).toHaveBeenCalledTimes(1);
    expect(batchSendMock).toHaveBeenCalledWith([
      {
        from: "Sokosumi <no-reply@example.com>",
        to: "a@example.com",
        subject: "A",
        html: "<p>A</p>",
        tags: [{ name: "category", value: "job-final-status" }],
      },
      {
        from: "Sokosumi <no-reply@example.com>",
        to: "b@example.com",
        subject: "B",
        html: "<p>B</p>",
        tags: [{ name: "category", value: "job-input-required" }],
      },
    ]);
    expect(emailsSendMock).not.toHaveBeenCalled();
  });

  it("passes bcc through on batch items", async () => {
    batchSendMock.mockResolvedValue({
      data: { data: [{ id: "email_bcc" }] },
      error: null,
    });

    const { sendEmails } = await import("./email.client");

    await sendEmails([
      {
        to: ["author@example.com"],
        bcc: ["ops@example.com"],
        subject: "Failure",
        html: "<p>Failed</p>",
        tag: "job-failure-notification",
      },
    ]);

    expect(batchSendMock).toHaveBeenCalledWith([
      {
        from: "Sokosumi <no-reply@example.com>",
        to: ["author@example.com"],
        bcc: ["ops@example.com"],
        subject: "Failure",
        html: "<p>Failed</p>",
        tags: [{ name: "category", value: "job-failure-notification" }],
      },
    ]);
  });

  it("chunks at RESEND_BATCH_MAX_SIZE so large sync bursts stay one request per 100", async () => {
    batchSendMock.mockImplementation(async (payload: unknown[]) => ({
      data: {
        data: payload.map((_, index) => ({ id: `email_${index}` })),
      },
      error: null,
    }));

    const { sendEmails, RESEND_BATCH_MAX_SIZE } = await import(
      "./email.client"
    );

    const inputs = Array.from(
      { length: RESEND_BATCH_MAX_SIZE + 1 },
      (_, index) => ({
        to: `user${index}@example.com`,
        subject: "Hello",
        html: "<p>Hi</p>",
        tag: "job-final-status",
      }),
    );

    const result = await sendEmails(inputs);

    expect(RESEND_BATCH_MAX_SIZE).toBe(100);
    expect(batchSendMock).toHaveBeenCalledTimes(2);
    expect(batchSendMock.mock.calls[0]?.[0]).toHaveLength(100);
    expect(batchSendMock.mock.calls[1]?.[0]).toHaveLength(1);
    expect(result).toHaveLength(RESEND_BATCH_MAX_SIZE + 1);
  });

  it("throws ErrorResponse fields when Resend batch returns an API error", async () => {
    batchSendMock.mockResolvedValue({
      data: null,
      error: {
        message: "rate_limit_exceeded",
        name: "rate_limit_exceeded",
        statusCode: 429,
      },
    });

    const { sendEmails } = await import("./email.client");

    await expect(
      sendEmails([
        {
          to: "user@example.com",
          subject: "Hello",
          html: "<p>Hi</p>",
          tag: "job-final-status",
        },
      ]),
    ).rejects.toMatchObject({
      message: "rate_limit_exceeded",
      name: "rate_limit_exceeded",
      statusCode: 429,
    });
  });

  it("throws when batch result length mismatches the chunk", async () => {
    batchSendMock.mockResolvedValue({
      data: { data: [{ id: "email_1" }] },
      error: null,
    });

    const { sendEmails } = await import("./email.client");

    await expect(
      sendEmails([
        {
          to: "a@example.com",
          subject: "A",
          html: "<p>A</p>",
          tag: "job-final-status",
        },
        {
          to: "b@example.com",
          subject: "B",
          html: "<p>B</p>",
          tag: "job-final-status",
        },
      ]),
    ).rejects.toThrow("Resend batch send returned unexpected result length");
  });

  it("throws when a batch item has no id", async () => {
    batchSendMock.mockResolvedValue({
      data: { data: [{}] },
      error: null,
    });

    const { sendEmails } = await import("./email.client");

    await expect(
      sendEmails([
        {
          to: "user@example.com",
          subject: "Hello",
          html: "<p>Hi</p>",
          tag: "job-final-status",
        },
      ]),
    ).rejects.toThrow("Resend batch send returned no id");
  });
});

describe("getReceivedEmail", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("reads a received email with Resend's authentication verdicts", async () => {
    receivingGetMock.mockResolvedValue({ data: receivedEmail(), error: null });

    const { getReceivedEmail } = await import("./email.client");

    await expect(getReceivedEmail(RECEIVED_EMAIL_ID)).resolves.toEqual({
      id: RECEIVED_EMAIL_ID,
      from: "Ada Lovelace <ada@acme.com>",
      subject: "Next week's posts",
      headers: { "mime-version": "1.0" },
      text: "Can you plan next week's posts?\n",
      html: "<p>Can you plan next week's posts?</p>",
      rawDownloadUrl: "https://inbound.resend.example/raw/4ef9a417?signature=x",
      authentication: { spf: "pass", dkim: "pass", dmarc: "pass" },
      attachmentCount: 0,
    });
    expect(receivingGetMock).toHaveBeenCalledWith(RECEIVED_EMAIL_ID);
  });

  it("keeps the email when raw MIME and verdicts are missing or malformed", async () => {
    receivingGetMock.mockResolvedValue({
      data: receivedEmail({
        raw: null,
        authentication: "pass",
        headers: null,
        text: null,
        html: null,
      }),
      error: null,
    });

    const { getReceivedEmail } = await import("./email.client");

    await expect(getReceivedEmail(RECEIVED_EMAIL_ID)).resolves.toMatchObject({
      rawDownloadUrl: null,
      authentication: null,
      headers: {},
      text: "",
      html: "",
    });
  });

  it("throws Resend's error", async () => {
    receivingGetMock.mockResolvedValue({
      data: null,
      error: { message: "Not found", name: "not_found", statusCode: 404 },
    });

    const { getReceivedEmail } = await import("./email.client");

    await expect(getReceivedEmail(RECEIVED_EMAIL_ID)).rejects.toMatchObject({
      name: "not_found",
      statusCode: 404,
    });
  });

  it("counts the email's attachments", async () => {
    receivingGetMock.mockResolvedValue({
      data: receivedEmail({
        attachments: [
          {
            id: "att-1",
            filename: "brief.pdf",
            size: 1000,
            content_type: "application/pdf",
            content_id: null,
            content_disposition: "attachment",
          },
        ],
      }),
      error: null,
    });

    const { getReceivedEmail } = await import("./email.client");

    await expect(getReceivedEmail(RECEIVED_EMAIL_ID)).resolves.toMatchObject({
      attachmentCount: 1,
    });
  });
});

describe("listReceivedEmailAttachments", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("lists each attachment with its signed download URL", async () => {
    receivingAttachmentsListMock.mockResolvedValue({
      data: {
        object: "list",
        has_more: false,
        data: [
          {
            id: "att-1",
            filename: "brief.pdf",
            size: 1000,
            content_type: "application/pdf",
            content_disposition: "attachment",
            download_url: "https://inbound.resend.example/att-1",
            expires_at: "2026-12-10T11:00:00.000Z",
          },
          {
            id: "att-2",
            size: 200,
            content_type: "image/png",
            content_disposition: "inline",
            content_id: "logo",
            download_url: "https://inbound.resend.example/att-2",
            expires_at: "2026-12-10T11:00:00.000Z",
          },
        ],
      },
      error: null,
    });

    const { listReceivedEmailAttachments } = await import("./email.client");

    await expect(
      listReceivedEmailAttachments(RECEIVED_EMAIL_ID),
    ).resolves.toEqual([
      {
        id: "att-1",
        filename: "brief.pdf",
        size: 1000,
        contentType: "application/pdf",
        inline: false,
        downloadUrl: "https://inbound.resend.example/att-1",
      },
      {
        id: "att-2",
        filename: null,
        size: 200,
        contentType: "image/png",
        inline: true,
        downloadUrl: "https://inbound.resend.example/att-2",
      },
    ]);
    expect(receivingAttachmentsListMock).toHaveBeenCalledWith({
      emailId: RECEIVED_EMAIL_ID,
      limit: 100,
    });
  });

  it("throws Resend's error", async () => {
    receivingAttachmentsListMock.mockResolvedValue({
      data: null,
      error: { message: "Not found", name: "not_found", statusCode: 404 },
    });

    const { listReceivedEmailAttachments } = await import("./email.client");

    await expect(
      listReceivedEmailAttachments(RECEIVED_EMAIL_ID),
    ).rejects.toMatchObject({ name: "not_found" });
  });
});

describe("Cuso's Resend Inbox", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  const reply = {
    inboxId: "inbox-1",
    threadId: "thread-1",
    emailId: "email-1",
    html: "<p>Hi</p>",
    text: "Hi",
    headers: { "Auto-Submitted": "auto-replied" },
    idempotencyKey: "delivery-1",
  };

  it("replies in a thread with the caller's idempotency key", async () => {
    inboxReplyMock.mockResolvedValue({ data: { id: "out-1" }, error: null });
    const { replyInInboxThread } = await import("./email.client");

    await expect(replyInInboxThread(reply)).resolves.toEqual({ id: "out-1" });
    const { idempotencyKey: _key, ...payload } = reply;
    expect(inboxReplyMock).toHaveBeenCalledWith(payload, {
      idempotencyKey: "delivery-1",
    });
  });

  it("hands no reply to Resend in an eval lane", async () => {
    const { runInEvalWorld } = await import("@/lib/evals/eval-world-context");
    const { replyInInboxThread } = await import("./email.client");

    const sent = await runInEvalWorld("ws-eval", () =>
      replyInInboxThread(reply),
    );

    expect(sent.id).toMatch(/^eval-email-[0-9a-f]{16}$/);
    expect(inboxReplyMock).not.toHaveBeenCalled();
  });

  it("starts a thread with a draft, then sends it, each with its own key", async () => {
    inboxDraftCreateMock.mockResolvedValue({
      data: { object: "inbox_draft", id: "draft-1" },
      error: null,
    });
    inboxDraftSendMock.mockResolvedValue({
      data: { id: "out-1" },
      error: null,
    });
    const { startInboxThread } = await import("./email.client");

    await expect(
      startInboxThread({
        inboxId: "inbox-1",
        to: "ada@acme.com",
        subject: "Your strategy is ready",
        html: "<p>Hi</p>",
        text: "Hi",
        headers: { "Auto-Submitted": "auto-generated" },
        idempotencyKey: "cuso-ask:row-1",
      }),
    ).resolves.toEqual({ id: "out-1" });
    expect(inboxDraftCreateMock).toHaveBeenCalledWith(
      {
        inboxId: "inbox-1",
        to: "ada@acme.com",
        subject: "Your strategy is ready",
        html: "<p>Hi</p>",
        text: "Hi",
      },
      { idempotencyKey: "cuso-ask:row-1:draft" },
    );
    expect(inboxDraftSendMock).toHaveBeenCalledWith(
      {
        inboxId: "inbox-1",
        draftId: "draft-1",
        headers: { "Auto-Submitted": "auto-generated" },
      },
      { idempotencyKey: "cuso-ask:row-1:send" },
    );
  });

  it("lists a thread's emails oldest first", async () => {
    inboxThreadEmailsListMock.mockResolvedValue({
      data: {
        object: "list",
        has_more: false,
        data: [
          {
            id: "b",
            direction: "inbound",
            received_at: "2026-12-11T10:05:00Z",
          },
          {
            id: "a",
            direction: "outbound",
            received_at: "2026-12-11T10:00:00Z",
          },
        ],
      },
      error: null,
    });
    const { listInboxThreadEmails } = await import("./email.client");

    await expect(listInboxThreadEmails("inbox-1", "thread-1")).resolves.toEqual(
      [
        { id: "a", direction: "outbound", receivedAt: "2026-12-11T10:00:00Z" },
        { id: "b", direction: "inbound", receivedAt: "2026-12-11T10:05:00Z" },
      ],
    );
  });
});

describe("listInboxThreadEmails pages", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("follows the cursor until Resend has no more", async () => {
    inboxThreadEmailsListMock
      .mockResolvedValueOnce({
        data: {
          object: "list",
          has_more: true,
          data: [
            {
              id: "b",
              direction: "inbound",
              received_at: "2026-12-11T10:05:00Z",
            },
          ],
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          object: "list",
          has_more: false,
          data: [
            {
              id: "a",
              direction: "inbound",
              received_at: "2026-12-11T10:00:00Z",
            },
          ],
        },
        error: null,
      });
    const { listInboxThreadEmails } = await import("./email.client");

    const emails = await listInboxThreadEmails("inbox-1", "thread-1");

    expect(emails.map((email) => email.id)).toEqual(["a", "b"]);
    expect(inboxThreadEmailsListMock).toHaveBeenLastCalledWith({
      inboxId: "inbox-1",
      threadId: "thread-1",
      limit: 100,
      after: "b",
    });
  });
});

describe("streamReceivedEmailAttachment", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    receivingAttachmentGetMock.mockResolvedValue({
      data: { id: "att_1", download_url: "https://files.resend.example/a?s=x" },
      error: null,
    });
  });

  it("streams the attachment from its signed URL under the byte cap", async () => {
    const live = new Response("file bytes");
    streamFetchMock.mockResolvedValue(live);
    const signal = new AbortController().signal;
    const { streamReceivedEmailAttachment } = await import("./email.client");

    const response = await streamReceivedEmailAttachment({
      emailId: RECEIVED_EMAIL_ID,
      attachmentId: "att_1",
      maxBytes: 1024,
      signal,
    });

    expect(response).toBe(live);
    expect(receivingAttachmentGetMock).toHaveBeenCalledWith({
      emailId: RECEIVED_EMAIL_ID,
      id: "att_1",
    });
    expect(streamFetchMock).toHaveBeenCalledWith(
      "https://files.resend.example/a?s=x",
      { maxResponseBytes: 1024, signal },
    );
  });

  it("closes the download and throws when the file host refuses", async () => {
    const refused = new Response("gone", { status: 403 });
    const cancel = vi.spyOn(refused.body as ReadableStream, "cancel");
    streamFetchMock.mockResolvedValue(refused);
    const { streamReceivedEmailAttachment } = await import("./email.client");

    await expect(
      streamReceivedEmailAttachment({
        emailId: RECEIVED_EMAIL_ID,
        attachmentId: "att_1",
        maxBytes: 1024,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(cancel).toHaveBeenCalledOnce();
  });
});
