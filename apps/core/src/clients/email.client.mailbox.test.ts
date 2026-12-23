import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Mailbox helpers against the real Resend SDK: neither a thrown error nor
 * stderr may carry the address, the provider's message or a signed URL, even
 * with `RESEND_DEBUG` on.
 */
const ADDRESS = "canary-7f3a@mail.example.com";
const SIGNED_URL = "http://127.0.0.1/raw/att?signature=canary-sig-91c2";

vi.mock("@/config/env", () => ({
  getEnv: () => ({ RESEND_API_KEY: "re_test_key" }),
}));

// The repo's console guard already fails a test on any console.error or
// console.warn; these spies pass through and record what reached them.
let stderr: string[];
let consoleSpies: { mock: { calls: unknown[][] } }[];

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("RESEND_DEBUG", "true");
  stderr = [];
  consoleSpies = [
    vi.spyOn(console, "error"),
    vi.spyOn(console, "warn"),
    vi.spyOn(console, "log"),
  ];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function answer(status: number, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(body, {
        status,
        headers: { "content-type": "application/json" },
      }),
    ),
  );
}

async function thrown(call: () => Promise<unknown>) {
  const error = await call().then(
    () => expect.unreachable("the call should fail"),
    (failure: unknown) => failure,
  );
  return error as Error & { statusCode: unknown; cause?: unknown };
}

function expectNoCanary(error: unknown) {
  const seen = [
    JSON.stringify(error, Object.getOwnPropertyNames(error)),
    String(error),
    ...stderr,
    ...consoleSpies.flatMap((spy) =>
      spy.mock.calls.map((call) => JSON.stringify(call)),
    ),
  ].join("\n");
  expect(seen).not.toContain(ADDRESS);
  expect(seen).not.toContain("canary-sig-91c2");
  expect(seen).not.toContain("provider says");
  expect(consoleSpies.every((spy) => spy.mock.calls.length === 0)).toBe(true);
}

describe("Mailbox Resend helpers", () => {
  it("throw only the status and error class for a provider error", async () => {
    answer(404, {
      name: "not_found",
      message: `provider says no inbox ${ADDRESS}`,
      statusCode: 404,
    });
    const { getInbox } = await import("./email.client");

    const error = await thrown(() => getInbox(ADDRESS));

    expect(error).toMatchObject({
      name: "not_found",
      statusCode: 404,
      message: "Resend inbox get failed",
    });
    expect(error.cause).toBeUndefined();
    expectNoCanary(error);
  });

  it("keep the signed URL out of a refused download", async () => {
    answer(200, {
      object: "attachment",
      id: "att",
      download_url: SIGNED_URL,
    });
    const { streamReceivedEmailAttachment } = await import("./email.client");

    const error = await thrown(() =>
      streamReceivedEmailAttachment({
        emailId: "email",
        attachmentId: "att",
        maxBytes: 1024,
        signal: new AbortController().signal,
      }),
    );

    expect(error.message).toBe("Resend attachment download failed");
    expect(error.cause).toBeUndefined();
    expectNoCanary(error);
  });

  it("create an inbox with forwarding off, and tell a refusal from a lost answer", async () => {
    const { signal } = new AbortController();
    const create = async () => {
      const { createInbox } = await import("./email.client");
      return createInbox(
        {
          emailAddress: ADDRESS,
          name: "Sales",
          fromName: "Sales",
          forwarding: false,
        },
        signal,
      );
    };
    answer(201, { object: "inbox", id: "inbox-1" });
    await expect(create()).resolves.toEqual({ id: "inbox-1" });
    const [, request] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(JSON.parse(String(request?.body))).toEqual({
      email_address: ADDRESS,
      name: "Sales",
      from_name: "Sales",
      forwarding: false,
    });
    expect(request?.signal).toBe(signal);

    answer(409, {
      name: "validation_error",
      message: `provider says ${ADDRESS} is taken`,
      statusCode: 409,
    });
    const refused = await thrown(create);
    expect(refused).toMatchObject({ statusCode: 409 });
    expectNoCanary(refused);

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error(ADDRESS)));
    const lost = await thrown(create);
    expect(lost).toMatchObject({ statusCode: null });
    expectNoCanary(lost);
  });

  it("send a reply that names no recipient, sender or HTML", async () => {
    const { signal } = new AbortController();
    answer(200, { id: "sent-1" });
    const { replyFromMailbox } = await import("./email.client");

    await expect(
      replyFromMailbox({
        inboxId: "inbox-a",
        threadId: "thread-1",
        emailId: "email-1",
        text: "Hi",
        idempotencyKey: "mailbox-reply:mb:u:d",
        signal,
      }),
    ).resolves.toEqual({ id: "sent-1" });

    const [url, request] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(String(url)).toMatch(
      /\/inboxes\/inbox-a\/threads\/thread-1\/emails\/email-1\/reply$/,
    );
    expect(JSON.parse(String(request?.body))).toEqual({
      text: "Hi",
      // A person wrote it: no Auto-Submitted (RFC 3834).
      headers: { "X-Auto-Response-Suppress": "OOF, AutoReply" },
    });
    expect(new Headers(request?.headers).get("idempotency-key")).toBe(
      "mailbox-reply:mb:u:d",
    );
    expect(request?.signal).toBe(signal);
  });

  it("keep the provider's words out of a refused reply", async () => {
    answer(422, {
      name: "validation_error",
      message: `provider says ${ADDRESS} bounced`,
      statusCode: 422,
    });
    const { replyFromMailbox } = await import("./email.client");

    const error = await thrown(() =>
      replyFromMailbox({
        inboxId: "inbox-a",
        threadId: "thread-1",
        emailId: "email-1",
        text: "Hi",
        idempotencyKey: "key",
        signal: new AbortController().signal,
      }),
    );

    expect(error).toMatchObject({
      statusCode: 422,
      message: "Resend inbox reply failed",
    });
    expectNoCanary(error);
  });
});
