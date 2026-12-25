import type { ReceivedEmail } from "@/clients/email.client";

/* biome-ignore lint/suspicious/noExplicitAny: a test's own functions, of any shape. */
type Fake = (...args: any[]) => unknown;

/** What a test answers for Resend. One that throws becomes the SDK's `error`. */
export interface FakeMailboxResend {
  getInbox?: Fake;
  getInboxAgent?: Fake;
  listInboxes?: Fake;
  listInboxThreads?: Fake;
  searchInboxThreads?: Fake;
  getInboxThread?: Fake;
  /** Gets the ids and folder. */
  moveInboxThread?: Fake;
  listInboxThreadMessages?: Fake;
  getInboxThreadMessage?: Fake;
  /** Gets the inbox and the request's signal. */
  createInbox?: Fake;
  deleteInbox?: Fake;
  /** Gets the reply with its `idempotencyKey` and `signal`. */
  reply?: Fake;
  forward?: Fake;
  /** Gets the draft, and its idempotency key when it has one. */
  createDraft?: Fake;
  listDrafts?: Fake;
  /** Gets the draft's ids with its `idempotencyKey` and `signal`. */
  sendDraft?: Fake;
  getDraft?: Fake;
  updateDraft?: Fake;
  deleteDraft?: Fake;
  /** Answers a `ReceivedEmail`. */
  getReceivedEmail?: Fake;
}

const sdk =
  (call: Fake | undefined) =>
  async (...args: unknown[]) => {
    if (!call) throw new Error("This test fakes no such call to Resend");
    try {
      return { data: await call(...args), error: null };
    } catch (thrown) {
      const {
        name,
        message,
        statusCode = null,
      } = thrown as Error & {
        statusCode?: number | null;
      };
      return { data: null, error: { name, message, statusCode } };
    }
  };

/**
 * The `resend` package for `vi.mock("resend", …)`. The Mailbox module stays
 * real above it: its window, its order of calls and what a failure means.
 */
export function fakeResendSdk(fake: FakeMailboxResend) {
  return {
    Resend: class {
      inboxes = {
        get: (id: string) => sdk(fake.getInbox)(id),
        list: sdk(fake.listInboxes),
        agent: { get: sdk(fake.getInboxAgent) },
        create: (input: unknown, { signal }: { signal: AbortSignal }) =>
          sdk(fake.createInbox)(input, signal),
        remove: (id: string, { signal }: { signal: AbortSignal }) =>
          sdk(fake.deleteInbox)(id, signal),
        drafts: {
          create: (draft: unknown, options?: { idempotencyKey?: string }) =>
            sdk(fake.createDraft)(
              draft,
              ...(options?.idempotencyKey ? [options.idempotencyKey] : []),
            ),
          list: sdk(fake.listDrafts),
          send: (draft: object, options: object) =>
            sdk(fake.sendDraft)({ ...draft, ...options }),
          get: sdk(fake.getDraft),
          update: (draft: unknown) => sdk(fake.updateDraft)(draft),
          remove: sdk(fake.deleteDraft),
        },
        threads: {
          list: sdk(fake.listInboxThreads),
          get: (ids: unknown) => sdk(fake.getInboxThread)(ids),
          update: (move: unknown) => sdk(fake.moveInboxThread)(move),
          search: (options: unknown) => sdk(fake.searchInboxThreads)(options),
          emails: {
            get: sdk(fake.getInboxThreadMessage),
            list: sdk(fake.listInboxThreadMessages),
            // The headers are the module's own; its test checks them.
            reply: (
              { headers: _, ...reply }: { headers: unknown },
              options: object,
            ) => sdk(fake.reply)({ ...reply, ...options }),
            forward: (forward: object, options: object) =>
              sdk(fake.forward)({ ...forward, ...options }),
          },
        },
      };
      emails = {
        receiving: {
          get: sdk(async (id: string) => {
            const { rawDownloadUrl, ...email } = (await fake.getReceivedEmail?.(
              id,
            )) as ReceivedEmail;
            return {
              ...email,
              raw: rawDownloadUrl ? { download_url: rawDownloadUrl } : null,
            };
          }),
          attachments: {
            get: sdk(({ emailId, id }: { emailId: string; id: string }) => ({
              download_url: `https://files.resend.test/${emailId}/${id}`,
            })),
          },
        },
      };
    },
  };
}

/** `@sokosumi/net` for the signed downloads: the raw email and the attachment. */
export function fakeResendDownloads(fake: { raw?: Fake; attachment?: Fake }) {
  return {
    ssrfSafeFetch: async (url: string) =>
      new Response((await fake.raw?.(url)) as Buffer<ArrayBuffer>),
    ssrfSafeStreamFetch: async (
      url: string,
      options: { maxResponseBytes: number; signal: AbortSignal },
    ) => {
      const [emailId, attachmentId] = new URL(url).pathname.slice(1).split("/");
      return fake.attachment?.({
        emailId,
        attachmentId,
        maxBytes: options.maxResponseBytes,
        signal: options.signal,
      });
    },
  };
}
