import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  type MailboxRegistrationInput,
  planMailboxRegistration,
  registerMailbox,
} from "./mailbox-register.service";

const mocks = vi.hoisted(() => ({
  getInbox: vi.fn(),
  getInboxAgent: vi.fn(),
  listInboxThreads: vi.fn(),
  mailboxFindFirst: vi.fn(),
  workspaceFindUnique: vi.fn(),
  userFindUnique: vi.fn(),
  tx: {
    $executeRaw: vi.fn(),
    workspace: { findUniqueOrThrow: vi.fn() },
    mailbox: { count: vi.fn(), create: vi.fn() },
    member: { findFirst: vi.fn() },
  },
}));

vi.mock("@/clients/email.client", () => ({
  getInbox: mocks.getInbox,
  getInboxAgent: mocks.getInboxAgent,
  listInboxThreads: mocks.listInboxThreads,
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    mailbox: { findFirst: mocks.mailboxFindFirst },
    workspace: { findUnique: mocks.workspaceFindUnique },
    user: { findUnique: mocks.userFindUnique },
    $transaction: async (run: (tx: unknown) => unknown) => run(mocks.tx),
  },
}));
vi.mock("@/lib/evlog", () => ({ createCoreLogger: () => ({ emit: vi.fn() }) }));

const ENV = {
  MAILBOX_DOMAIN: "cmo.test",
  CUSO_EMAIL_INBOX_ID: "cuso-inbox",
  CUSO_EMAIL_FROM: "cuso@cmo.test",
};

const input: MailboxRegistrationInput = {
  inboxId: "inbox-a",
  workspaceId: "ws-1",
  memberUserId: "user-1",
  memberAccess: "reply",
  reason: "Staff pilot for sales",
  historyAuthorized: null,
  operatorUserId: "operator-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getInbox.mockResolvedValue({
    id: "inbox-a",
    name: "Sales",
    email_address: "Sales@cmo.test",
    from_name: "Acme Sales",
  });
  mocks.getInboxAgent.mockResolvedValue({
    instructions: null,
    tone: null,
    actions: [],
  });
  mocks.listInboxThreads.mockResolvedValue({ data: [], has_more: false });
  mocks.mailboxFindFirst.mockResolvedValue(null);
  mocks.workspaceFindUnique.mockResolvedValue({
    organizationId: "org-1",
    organization: { name: "Acme", slug: "acme" },
    _count: { mailboxes: 0 },
  });
  mocks.userFindUnique.mockResolvedValue({
    emailVerified: true,
    members: [{ id: "m-1" }],
  });
  mocks.tx.workspace.findUniqueOrThrow.mockResolvedValue({
    organizationId: "org-1",
  });
  mocks.tx.mailbox.count.mockResolvedValue(0);
  mocks.tx.member.findFirst.mockResolvedValue({ id: "m-1" });
  mocks.tx.mailbox.create.mockResolvedValue({ id: "mailbox-1" });
});

describe("planMailboxRegistration", () => {
  it("takes the address from Resend's answer, lower-cased", async () => {
    const plan = await planMailboxRegistration(input, ENV);
    expect(plan).toMatchObject({
      address: "sales@cmo.test",
      displayName: "Acme Sales",
      organizationSlug: "acme",
      hasHistory: false,
    });
  });

  it.each([
    "MAILBOX_DOMAIN",
    "CUSO_EMAIL_INBOX_ID",
    "CUSO_EMAIL_FROM",
  ] as const)(
    "refuses to run without %s, before calling Resend",
    async (name) => {
      await expect(
        planMailboxRegistration(input, { ...ENV, [name]: undefined }),
      ).rejects.toThrow(/must all be set/);
      expect(mocks.getInbox).not.toHaveBeenCalled();
    },
  );

  const refusals: [string, () => void, RegExp][] = [
    [
      "Cuso's inbox id",
      () =>
        mocks.getInbox.mockResolvedValue({
          id: "cuso-inbox",
          email_address: "x@cmo.test",
        }),
      /Cuso's inbox/,
    ],
    [
      "Cuso's address",
      () =>
        mocks.getInbox.mockResolvedValue({
          id: "inbox-a",
          name: "",
          email_address: "CUSO@cmo.test",
          from_name: null,
        }),
      /Cuso's address/,
    ],
    [
      "another domain",
      () =>
        mocks.getInbox.mockResolvedValue({
          id: "inbox-a",
          name: "",
          email_address: "sales@other.test",
          from_name: null,
        }),
      /not on MAILBOX_DOMAIN/,
    ],
    [
      "a reserved address",
      () =>
        mocks.getInbox.mockResolvedValue({
          id: "inbox-a",
          name: "",
          email_address: "billing@cmo.test",
          from_name: null,
        }),
      /reserved/,
    ],
    [
      "forwarding on",
      () =>
        mocks.getInbox.mockResolvedValue({
          id: "inbox-a",
          name: "",
          email_address: "sales@cmo.test",
          from_name: null,
          forwarding: true,
        }),
      /forwards/,
    ],
    [
      "agent instructions",
      () =>
        mocks.getInboxAgent.mockResolvedValue({
          instructions: "Reply nicely",
          tone: null,
          actions: [],
        }),
      /agent settings/,
    ],
    [
      "agent actions",
      () =>
        mocks.getInboxAgent.mockResolvedValue({
          instructions: null,
          tone: null,
          actions: ["archive"],
        }),
      /agent settings/,
    ],
    [
      "an inbox with threads",
      () =>
        mocks.listInboxThreads.mockResolvedValue({
          data: [{ id: "t" }],
          has_more: false,
        }),
      /history-authorized/,
    ],
    [
      "a mapped inbox or address",
      () => mocks.mailboxFindFirst.mockResolvedValue({ id: "mailbox-0" }),
      /already mapped/,
    ],
    [
      "a personal workspace",
      () =>
        mocks.workspaceFindUnique.mockResolvedValue({
          organizationId: null,
          organization: null,
          _count: { mailboxes: 0 },
        }),
      /personal workspace/,
    ],
    [
      "a Workspace at the cap",
      () =>
        mocks.workspaceFindUnique.mockResolvedValue({
          organizationId: "org-1",
          organization: { name: "Acme", slug: "acme" },
          _count: { mailboxes: 3 },
        }),
      /cap/,
    ],
    [
      "an unverified first member",
      () =>
        mocks.userFindUnique.mockResolvedValue({
          emailVerified: false,
          members: [{ id: "m" }],
        }),
      /verified member/,
    ],
    [
      "a first member outside the Organization",
      () =>
        mocks.userFindUnique.mockResolvedValue({
          emailVerified: true,
          members: [],
        }),
      /verified member/,
    ],
  ];

  it.each(refusals)("refuses %s", async (_case, arrange, message) => {
    arrange();
    await expect(
      planMailboxRegistration(
        {
          ...input,
          inboxId: _case === "Cuso's inbox id" ? "cuso-inbox" : input.inboxId,
        },
        ENV,
      ),
    ).rejects.toThrow(message);
  });

  it("accepts an inbox with threads when the history is authorized", async () => {
    mocks.listInboxThreads.mockResolvedValue({
      data: [{ id: "t" }],
      has_more: false,
    });
    const plan = await planMailboxRegistration(
      { ...input, historyAuthorized: "Owner agreed on 2026-12-21" },
      ENV,
    );
    expect(plan.hasHistory).toBe(true);
  });

  it("refuses without a reason", async () => {
    await expect(
      planMailboxRegistration({ ...input, reason: " " }, ENV),
    ).rejects.toThrow(/--reason/);
  });
});

describe("registerMailbox", () => {
  it("writes the ACTIVE Mailbox with its reason and first roster member", async () => {
    mocks.listInboxThreads.mockResolvedValue({
      data: [{ id: "t" }],
      has_more: false,
    });
    const plan = await planMailboxRegistration(
      { ...input, historyAuthorized: "Owner agreed" },
      ENV,
    );
    expect(await registerMailbox(plan)).toEqual({ mailboxId: "mailbox-1" });
    expect(mocks.tx.$executeRaw).toHaveBeenCalledOnce();
    expect(mocks.tx.mailbox.create.mock.calls[0]?.[0].data).toMatchObject({
      address: "sales@cmo.test",
      resendInboxId: "inbox-a",
      state: "ACTIVE",
      registrationReason:
        "Staff pilot for sales\nHistory authorized: Owner agreed",
      members: {
        create: {
          userId: "user-1",
          access: "reply",
          addedByUserId: "operator-1",
        },
      },
    });
  });

  it("rechecks the cap and the Member row under the Workspace lock", async () => {
    const plan = await planMailboxRegistration(input, ENV);
    mocks.tx.mailbox.count.mockResolvedValue(3);
    await expect(registerMailbox(plan)).rejects.toThrow(/cap/);
    mocks.tx.mailbox.count.mockResolvedValue(0);
    mocks.tx.member.findFirst.mockResolvedValue(null);
    await expect(registerMailbox(plan)).rejects.toThrow(
      /left the Organization/,
    );
    expect(mocks.tx.mailbox.create).not.toHaveBeenCalled();
  });
});
