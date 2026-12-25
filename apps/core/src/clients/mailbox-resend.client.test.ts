import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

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
/** The count Redis answers for the current second, and the seconds asked for. */
const redis = vi.hoisted(() => ({ count: vi.fn() }));
vi.mock("@/lib/redis-rate-limit", () => ({
  incrementRedisRateLimit: redis.count,
}));

const NO_WAIT = { waitSeconds: 0 };

// The repo's console guard already fails a test on any console.error or
// console.warn; these spies pass through and record what reached them.
let stderr: string[];
let consoleSpies: { mock: { calls: unknown[][] } }[];

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("RESEND_DEBUG", "true");
  redis.count.mockReset().mockResolvedValue(1);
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

const REPLY = {
  inboxId: "inbox-a",
  threadId: "thread-1",
  emailId: "email-1",
  text: "Hi",
  idempotencyKey: "key",
};

describe("Mailbox Resend helpers", () => {
  it("throw only the status and error class for a provider error", async () => {
    answer(404, {
      name: "not_found",
      message: `provider says no inbox ${ADDRESS}`,
      statusCode: 404,
    });
    const { getInbox } = await import("./mailbox-resend.client");

    const error = await thrown(() => getInbox(ADDRESS, NO_WAIT));

    expect(error).toMatchObject({
      name: "not_found",
      statusCode: 404,
      message: "Resend inbox get failed",
    });
    expect(error.cause).toBeUndefined();
    expectNoCanary(error);
  });

  it("search with one slot, and keep the words out of a failure", async () => {
    answer(422, {
      name: "validation_error",
      message: `provider says no to ${ADDRESS}`,
      statusCode: 422,
    });
    const { searchInboxThreads } = await import("./mailbox-resend.client");

    const error = await thrown(() =>
      searchInboxThreads(
        {
          inboxId: "inbox-1",
          query: ADDRESS,
          folders: ["inbox", "archive", "sent"],
          after: "thread-1",
        },
        { ...NO_WAIT, beforeCall: async () => {} },
      ),
    );

    const url = new URL(String(vi.mocked(fetch).mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/inboxes/inbox-1/threads/search");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      query: ADDRESS,
      folders: "inbox,archive,sent",
      after: "thread-1",
    });
    expect(redis.count).toHaveBeenCalledOnce();
    expect(error).toMatchObject({
      statusCode: 422,
      message: "Resend inbox thread search failed",
    });
    expectNoCanary(error);
  });

  it("keep the signed URL out of a refused download", async () => {
    answer(200, {
      object: "attachment",
      id: "att",
      download_url: SIGNED_URL,
    });
    const { streamReceivedEmailAttachment } = await import(
      "./mailbox-resend.client"
    );

    const error = await thrown(() =>
      streamReceivedEmailAttachment(
        {
          emailId: "email",
          attachmentId: "att",
          maxBytes: 1024,
          signal: new AbortController().signal,
        },
        NO_WAIT,
      ),
    );

    expect(error.message).toBe("Resend attachment download failed");
    // The lookup and the download share one slot.
    expect(redis.count).toHaveBeenCalledOnce();
    expect(error.cause).toBeUndefined();
    expectNoCanary(error);
  });

  it("create an inbox with forwarding off, and tell a refusal from a lost answer", async () => {
    const create = async () => {
      const { createInbox } = await import("./mailbox-resend.client");
      return createInbox(
        {
          emailAddress: ADDRESS,
          name: "Sales",
          fromName: "Sales",
          forwarding: false,
        },
        { ...NO_WAIT, beforeCall: async () => {} },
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
    expect(request?.signal).toBeInstanceOf(AbortSignal);

    answer(409, {
      name: "validation_error",
      message: `provider says ${ADDRESS} is taken`,
      statusCode: 409,
    });
    const refused = await thrown(create);
    expect(refused).toMatchObject({ failure: "taken", statusCode: 409 });
    expectNoCanary(refused);

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error(ADDRESS)));
    const lost = await thrown(create);
    expect(lost).toMatchObject({ failure: "unclear", statusCode: null });
    expectNoCanary(lost);
  });

  it("send a reply that names no recipient, sender or HTML", async () => {
    answer(200, { id: "sent-1" });
    const { reserveMailboxReply } = await import("./mailbox-resend.client");

    const send = await reserveMailboxReply(NO_WAIT);
    await expect(
      send({ ...REPLY, idempotencyKey: "mailbox-reply:mb:u:d" }, 15_000),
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
    expect(request?.signal).toBeInstanceOf(AbortSignal);
  });

  it("send files as base64 content, never as an address to fetch", async () => {
    const file = {
      filename: "a.pdf",
      contentType: "application/pdf",
      content: Buffer.from("pdf"),
    };
    const sent = {
      filename: "a.pdf",
      content_type: "application/pdf",
      content: Buffer.from("pdf").toString("base64"),
    };
    const { createMailboxDraft, reserveMailboxReply } = await import(
      "./mailbox-resend.client"
    );
    answer(200, { id: "sent-1" });
    const send = await reserveMailboxReply(NO_WAIT);
    await send({ ...REPLY, attachments: [file] }, 15_000);
    const [, reply] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(JSON.parse(String(reply?.body)).attachments).toEqual([sent]);

    answer(200, { id: "draft-1" });
    await createMailboxDraft(
      {
        inboxId: "inbox-a",
        to: ["bob@x.test"],
        subject: "Hi",
        text: "Hi",
        attachments: [file],
      },
      NO_WAIT,
    );
    const [, draft] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(JSON.parse(String(draft?.body)).attachments).toEqual([sent]);
  });

  it("save a reply draft on its email, and leave its files alone in an update without any", async () => {
    const { createMailboxDraft, updateMailboxDraft } = await import(
      "./mailbox-resend.client"
    );
    answer(200, { id: "draft-1" });
    await createMailboxDraft(
      {
        inboxId: "inbox-a",
        threadId: "thread-1",
        replyToEmailId: "email-1",
        to: ["ann@x.test"],
        text: "Hi",
      },
      NO_WAIT,
    );
    const [, created] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(JSON.parse(String(created?.body))).toEqual({
      thread_id: "thread-1",
      reply_to_email_id: "email-1",
      to: ["ann@x.test"],
      text: "Hi",
    });

    answer(200, { id: "draft-1" });
    await updateMailboxDraft(
      { inboxId: "inbox-a", draftId: "draft-1", cc: [], bcc: [], text: null },
      NO_WAIT,
    );
    const [url, updated] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(String(url)).toMatch(/\/inboxes\/inbox-a\/drafts\/draft-1$/);
    expect(JSON.parse(String(updated?.body))).toEqual({
      cc: [],
      bcc: [],
      text: null,
    });
  });

  it("forward an email with its recipients and no files or subject of ours", async () => {
    answer(200, { id: "sent-1" });
    const { reserveMailboxForward } = await import("./mailbox-resend.client");
    const send = await reserveMailboxForward(NO_WAIT);
    const { text: _, ...email } = REPLY;
    await expect(
      send({ ...email, to: ["bob@x.test"], idempotencyKey: "key-1" }, 15_000),
    ).resolves.toEqual({ id: "sent-1" });
    const [url, request] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(String(url)).toMatch(
      /\/inboxes\/inbox-a\/threads\/thread-1\/emails\/email-1\/forward$/,
    );
    expect(JSON.parse(String(request?.body))).toEqual({ to: ["bob@x.test"] });
    expect(new Headers(request?.headers).get("idempotency-key")).toBe("key-1");
  });

  it("keep the provider's words out of a refused reply", async () => {
    answer(422, {
      name: "validation_error",
      message: `provider says ${ADDRESS} bounced`,
      statusCode: 422,
    });
    const { reserveMailboxReply } = await import("./mailbox-resend.client");

    const outcome = await (await reserveMailboxReply(NO_WAIT))(REPLY, 15_000);

    if (!("refused" in outcome)) expect.unreachable("Resend refused it");
    const error = outcome.refused;
    expect(error).toMatchObject({
      statusCode: 422,
      message: "Resend inbox reply failed",
    });
    expectNoCanary(error);
  });
});

describe("the shared window", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks once for a caller that cannot wait, and never calls Resend without a slot", async () => {
    answer(200, { id: "inbox-1" });
    const { getInbox } = await import("./mailbox-resend.client");
    // Over 3 a second, and Redis down.
    for (const count of [4, undefined]) {
      redis.count.mockReset().mockResolvedValue(count);
      await expect(getInbox("inbox-1", NO_WAIT)).rejects.toMatchObject({
        failure: "busy",
      });
      expect(redis.count).toHaveBeenCalledOnce();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("leaves people two of three calls a second when autosaves use theirs", async () => {
    answer(200, { id: "draft-1" });
    const { getMailboxDraft } = await import("./mailbox-resend.client");
    const counts = new Map<string, number>();
    redis.count.mockReset().mockImplementation(async (key: string) => {
      const name = key.replace(/:\d+$/, "");
      counts.set(name, (counts.get(name) ?? 0) + 1);
      return counts.get(name);
    });
    const ids = { inboxId: "inbox-1", draftId: "draft-1" };
    const autosave = { waitSeconds: 0, autosave: true };
    await getMailboxDraft(ids, autosave);
    for (let save = 0; save < 3; save += 1)
      await expect(getMailboxDraft(ids, autosave)).rejects.toMatchObject({
        failure: "busy",
      });
    await getMailboxDraft(ids, NO_WAIT);
    await getMailboxDraft(ids, NO_WAIT);
    await expect(getMailboxDraft(ids, NO_WAIT)).rejects.toMatchObject({
      failure: "busy",
    });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("gives an inbox read a deadline", async () => {
    answer(200, { id: "inbox-1" });
    const { getInbox } = await import("./mailbox-resend.client");
    await getInbox("inbox-1", NO_WAIT);
    expect(vi.mocked(fetch).mock.calls[0]?.[1]?.signal).toBeInstanceOf(
      AbortSignal,
    );
  });

  it("moves a thread only after the caller was checked again", async () => {
    answer(200, { object: "thread", id: "t-1", folder: "trash" });
    const { moveInboxThread } = await import("./mailbox-resend.client");
    const move = {
      inboxId: "inbox-1",
      threadId: "t-1",
      folder: "trash" as const,
    };

    await expect(
      moveInboxThread(move, {
        ...NO_WAIT,
        beforeCall: () => Promise.reject(new Error("only reads by now")),
      }),
    ).rejects.toThrow("only reads by now");
    expect(fetch).not.toHaveBeenCalled();

    await moveInboxThread(move, { ...NO_WAIT, beforeCall: async () => {} });
    const [url, init] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(String(url)).toMatch(/\/inboxes\/inbox-1\/threads\/t-1$/);
    expect(init?.method).toBe("PATCH");
    expect(JSON.parse(String(init?.body))).toEqual({ folder: "trash" });
  });

  it("tries once in each second a caller can wait", async () => {
    vi.useFakeTimers({ now: 10_400 });
    answer(200, { id: "inbox-1" });
    const { getInbox } = await import("./mailbox-resend.client");

    redis.count.mockResolvedValueOnce(4).mockResolvedValueOnce(3);
    const served = getInbox("inbox-1", { waitSeconds: 2 });
    await vi.advanceTimersByTimeAsync(600);
    await expect(served).resolves.toMatchObject({ id: "inbox-1" });

    redis.count.mockReset().mockResolvedValue(4);
    const refused = expect(
      getInbox("inbox-1", { waitSeconds: 2 }),
    ).rejects.toMatchObject({ failure: "busy" });
    await vi.advanceTimersByTimeAsync(2_000);
    await refused;
    expect(redis.count.mock.calls.map(([key]) => key)).toEqual([
      "mailbox-resend-window:11",
      "mailbox-resend-window:12",
    ]);
  });

  it.each(["createInbox", "deleteInbox"] as const)(
    "%s rechecks the admin after the wait and before Resend is asked",
    async (name) => {
      vi.useFakeTimers({ now: 10_400 });
      answer(200, { id: "inbox-1" });
      const client = await import("./mailbox-resend.client");
      const call = (beforeCall: () => Promise<void>) =>
        name === "createInbox"
          ? client.createInbox(
              { emailAddress: ADDRESS, name: "Sales" },
              { waitSeconds: 2, beforeCall },
            )
          : client.deleteInbox("inbox-1", { waitSeconds: 2, beforeCall });

      redis.count.mockResolvedValueOnce(4).mockResolvedValue(1);
      const recheck = vi.fn(async () => {
        expect(redis.count).toHaveBeenCalledTimes(2);
        expect(fetch).not.toHaveBeenCalled();
      });
      const asked = call(recheck);
      await vi.advanceTimersByTimeAsync(600);
      await asked;
      expect(recheck).toHaveBeenCalledOnce();
      expect(fetch).toHaveBeenCalledOnce();

      const lost = new Error("Admin access required");
      await expect(call(() => Promise.reject(lost))).rejects.toBe(lost);
      expect(fetch).toHaveBeenCalledOnce();
    },
  );
});

it("reads a reply's 409 as unclear: its own first request may still run", async () => {
  answer(409, { name: "concurrent_idempotent_requests", statusCode: 409 });
  const { reserveMailboxReply } = await import("./mailbox-resend.client");
  redis.count.mockResolvedValueOnce(1).mockResolvedValue(4);
  const send = await reserveMailboxReply(NO_WAIT);
  await expect(send(REPLY, 15_000)).resolves.toMatchObject({
    unclear: { failure: "unclear", statusCode: 409 },
  });
});

it("sends one reply per reservation, however often it is called", async () => {
  answer(200, { id: "sent-1" });
  const { reserveMailboxReply } = await import("./mailbox-resend.client");
  const send = await reserveMailboxReply(NO_WAIT);

  const calls = await Promise.allSettled(
    ["a", "b", "c", "d"].map((idempotencyKey) =>
      send({ ...REPLY, idempotencyKey }, 15_000),
    ),
  );

  expect(calls.map(({ status }) => status)).toEqual([
    "fulfilled",
    "rejected",
    "rejected",
    "rejected",
  ]);
  expect(fetch).toHaveBeenCalledOnce();
  expect(redis.count).toHaveBeenCalledOnce();
});

it("a raw download takes a slot, and a third at once is turned away", async () => {
  vi.doMock("@sokosumi/net", async () =>
    (await import("@/test-fixtures/mailbox-resend")).fakeResendDownloads({
      raw: async () => Buffer.from("raw"),
    }),
  );
  onTestFinished(() => {
    vi.doUnmock("@sokosumi/net");
  });
  const { readMailboxRawEmail } = await import("./mailbox-resend.client");
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  // `read` counts too: it is what a sender check spends its time on.
  const read = vi.fn(async (raw: Buffer) => {
    await held;
    return raw.toString();
  });
  const two = [1, 2].map(() => readMailboxRawEmail(SIGNED_URL, NO_WAIT, read));
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await expect(
    readMailboxRawEmail(SIGNED_URL, NO_WAIT, read),
  ).rejects.toMatchObject({ failure: "downloads-busy" });
  expect(redis.count).toHaveBeenCalledTimes(3);
  release();
  expect(await Promise.all(two)).toEqual(["raw", "raw"]);
});

describe("streamReceivedEmailAttachment", () => {
  const stream = vi.fn();
  const { signal } = new AbortController();
  const open = async () => {
    const { streamReceivedEmailAttachment } = await import(
      "./mailbox-resend.client"
    );
    return streamReceivedEmailAttachment(
      { emailId: "email", attachmentId: "att", maxBytes: 1024, signal },
      NO_WAIT,
    );
  };

  beforeEach(() => {
    answer(200, { id: "att", download_url: "https://files.resend.test/a?s=x" });
    vi.doMock("@sokosumi/net", () => ({ ssrfSafeStreamFetch: stream }));
  });
  afterEach(() => {
    vi.doUnmock("@sokosumi/net");
  });

  it("streams the attachment from its signed URL under the byte cap", async () => {
    const live = new Response("file bytes");
    stream.mockResolvedValue(live);

    expect(await open()).toBe(live);
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toMatch(
      /\/emails\/receiving\/email\/attachments\/att$/,
    );
    expect(stream).toHaveBeenCalledWith("https://files.resend.test/a?s=x", {
      maxResponseBytes: 1024,
      signal,
    });
  });

  it("closes the download and throws when the file host refuses", async () => {
    const refused = new Response("gone", { status: 403 });
    const cancel = vi.spyOn(refused.body as ReadableStream, "cancel");
    stream.mockResolvedValue(refused);

    await expect(open()).rejects.toMatchObject({ statusCode: 403 });
    expect(cancel).toHaveBeenCalledOnce();
  });
});
