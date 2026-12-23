import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  listConnectableInboxes,
  type MailboxRegistrationInput,
  parseRegistrationArgs,
  planMailboxRegistration,
  registerMailbox,
  registrationSummary,
} from "./mailbox-register.service";

const mocks = vi.hoisted(() => ({
  getInbox: vi.fn(),
  getInboxAgent: vi.fn(),
  listInboxes: vi.fn(),
  listInboxThreads: vi.fn(),
  mailboxFindFirst: vi.fn(),
  mailboxFindMany: vi.fn(),
  workspaceFindUnique: vi.fn(),
  userFindUnique: vi.fn(),
  slot: vi.fn(),
  tx: {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    workspace: { findUniqueOrThrow: vi.fn() },
    mailbox: { count: vi.fn(), create: vi.fn() },
  },
}));

vi.mock("resend", async () =>
  (await import("@/test-fixtures/mailbox-resend")).fakeResendSdk({
    getInbox: mocks.getInbox,
    getInboxAgent: mocks.getInboxAgent,
    listInboxes: mocks.listInboxes,
    listInboxThreads: mocks.listInboxThreads,
  }),
);
vi.mock("@/lib/db/prisma", () => ({
  default: {
    mailbox: {
      findFirst: mocks.mailboxFindFirst,
      findMany: mocks.mailboxFindMany,
    },
    workspace: { findUnique: mocks.workspaceFindUnique },
    user: { findUnique: mocks.userFindUnique },
    $transaction: async (run: (tx: unknown) => unknown) => run(mocks.tx),
  },
}));
vi.mock("@/lib/evlog", () => ({ createCoreLogger: () => ({ emit: vi.fn() }) }));
vi.mock("@/lib/mailbox/resend-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/resend-window")>()),
  takeMailboxResendSlot: mocks.slot,
}));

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
  allowReserved: null,
  operatorUserId: "operator-1",
};

/**
 * A live `resend inboxes get` of a normal inbox, redacted: no `forwarding`
 * field and `receiving_address: null`. A forwarding inbox answers a
 * generated receiving address instead.
 */
const NORMAL_INBOX = {
  object: "inbox",
  id: "inbox-a",
  name: "Sales",
  email_address: "Sales@cmo.test",
  domain_id: "domain-redacted",
  receiving_address: null,
  from_name: "Acme Sales",
  unread: 0,
  drafts: 0,
  last_received: null,
  created_at: "2026-12-21T10:00:00.000Z",
  updated_at: "2026-12-21T10:00:00.000Z",
};
const FORWARDING_INBOX = {
  ...NORMAL_INBOX,
  receiving_address: "fwd-redacted@inbound.resend.test",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getInbox.mockResolvedValue(NORMAL_INBOX);
  mocks.slot.mockResolvedValue(true);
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
    email: "ada@example.com",
    emailVerified: true,
    members: [{ id: "m-1" }],
  });
  mocks.tx.workspace.findUniqueOrThrow.mockResolvedValue({
    organizationId: "org-1",
  });
  mocks.tx.mailbox.count.mockResolvedValue(0);
  mocks.tx.$queryRaw.mockResolvedValue([
    { id: "user-1", email: "ada@example.com", emailVerified: true },
  ]);
  mocks.tx.mailbox.create.mockResolvedValue({ id: "mailbox-1" });
});

describe("listConnectableInboxes", () => {
  it("reads every page and leaves out Cuso's, other domains and mapped inboxes", async () => {
    const inbox = (id: string, email_address: string) => ({
      ...NORMAL_INBOX,
      id,
      email_address,
    });
    mocks.listInboxes
      .mockResolvedValueOnce({
        data: [
          inbox("cuso-inbox", "agent@cmo.test"),
          inbox("i-1", "c.uso@cmo.test"),
          inbox("i-2", "sales@other.test"),
          inbox("i-3", "mapped-id@cmo.test"),
          inbox("i-4", "Sales@cmo.test"),
        ],
        has_more: true,
      })
      .mockResolvedValueOnce({
        data: [inbox("i-5", "closed@cmo.test"), inbox("i-6", "info@cmo.test")],
        has_more: false,
      });
    mocks.mailboxFindMany.mockResolvedValue([
      { resendInboxId: "i-3", address: "old@cmo.test" },
      { resendInboxId: null, address: "closed@cmo.test" },
    ]);
    expect(await listConnectableInboxes(ENV)).toEqual([
      { id: "i-6", address: "info@cmo.test", name: "Acme Sales" },
      { id: "i-4", address: "sales@cmo.test", name: "Acme Sales" },
    ]);
    expect(mocks.listInboxes).toHaveBeenLastCalledWith({
      limit: 100,
      after: "i-4",
    });
  });
});

describe("planMailboxRegistration", () => {
  it("accepts the live shape of a normal inbox as forwarding off", async () => {
    await expect(planMailboxRegistration(input, ENV)).resolves.toMatchObject({
      address: "sales@cmo.test",
    });
  });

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
    ...["bi.lling@cmo.test", "mailer.daemon@cmo.test"].map(
      (email_address): [string, () => void, RegExp] => [
        `the reserved address ${email_address}`,
        () =>
          mocks.getInbox.mockResolvedValue({ ...NORMAL_INBOX, email_address }),
        /reserved/,
      ],
    ),
    [
      "an address that lower-cases to ASCII",
      () =>
        mocks.getInbox.mockResolvedValue({
          ...NORMAL_INBOX,
          email_address: "\u212Aites@cmo.test",
        }),
      /not plain ASCII/,
    ],
    [
      "a forwarding inbox (a generated receiving address)",
      () => mocks.getInbox.mockResolvedValue(FORWARDING_INBOX),
      /forwarding is off/,
    ],
    ...(
      [
        ["absent", { receiving_address: undefined }],
        ["not a string or null", { receiving_address: 0 }],
        ["null with forwarding on", { forwarding: true }],
        [
          "null with forwarding as an object",
          { forwarding: { enabled: true } },
        ],
      ] as const
    ).map(([kind, fields]): [string, () => void, RegExp] => [
      `receiving_address ${kind}`,
      () => mocks.getInbox.mockResolvedValue({ ...NORMAL_INBOX, ...fields }),
      /forwarding is off/,
    ]),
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

  it.each(["inbox", "archive", "spam", "trash", "sent"])(
    "asks for a reason when only the %s folder holds mail",
    async (folder) => {
      mocks.listInboxThreads.mockImplementation(
        async ({ folders = ["inbox"] }: { folders?: string[] }) => ({
          data: folders.includes(folder) ? [{ id: "t" }] : [],
          has_more: false,
        }),
      );
      await expect(planMailboxRegistration(input, ENV)).rejects.toThrow(
        /history-authorized/,
      );
    },
  );

  it("refuses a mapped inbox before it reads whether the inbox holds mail", async () => {
    const plan = await planMailboxRegistration(input, ENV);
    mocks.listInboxThreads.mockClear();
    mocks.listInboxThreads.mockResolvedValue({
      data: [{ id: "t" }],
      has_more: false,
    });
    mocks.mailboxFindFirst.mockResolvedValue({ id: "mailbox-0" });
    // The check, and the connect of a plan made before the inbox was mapped.
    for (const run of [
      () => planMailboxRegistration(input, ENV),
      () => registerMailbox(plan, ENV),
    ])
      await expect(run()).rejects.toThrow(/already mapped/);
    expect(mocks.listInboxThreads).not.toHaveBeenCalled();
    expect(mocks.tx.mailbox.create).not.toHaveBeenCalled();
  });

  it.each([
    ["holds mail", [{ id: "t" }]],
    ["is empty", []],
  ])(
    "says only that the inbox is mapped when it is connected during the thread read and %s",
    async (_case, data) => {
      const plan = await planMailboxRegistration(input, ENV);
      for (const run of [
        () => planMailboxRegistration(input, ENV),
        () =>
          planMailboxRegistration({ ...input, historyAuthorized: "ok" }, ENV),
        () => registerMailbox(plan, ENV),
      ]) {
        mocks.mailboxFindFirst.mockResolvedValue(null);
        mocks.listInboxThreads.mockImplementationOnce(async () => {
          mocks.mailboxFindFirst.mockResolvedValue({ id: "mailbox-0" });
          return { data, has_more: false };
        });
        await expect(run()).rejects.toMatchObject({
          message: "The inbox or address is already mapped (Mailbox mailbox-0)",
          kind: undefined,
        });
      }
      expect(mocks.tx.mailbox.create).not.toHaveBeenCalled();
    },
  );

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

  it("accepts a reserved address only with a stated reason", async () => {
    mocks.getInbox.mockResolvedValue({
      ...NORMAL_INBOX,
      email_address: "Support@cmo.test",
    });
    await expect(
      planMailboxRegistration({ ...input, allowReserved: " " }, ENV),
    ).rejects.toThrow(/--allow-reserved/);
    await expect(
      planMailboxRegistration(
        { ...input, allowReserved: "Owner's own inbox" },
        ENV,
      ),
    ).resolves.toMatchObject({ address: "support@cmo.test", isReserved: true });
  });

  it("still asks for the history authorization of a reserved address", async () => {
    mocks.getInbox.mockResolvedValue({
      ...NORMAL_INBOX,
      email_address: "support@cmo.test",
    });
    mocks.listInboxThreads.mockResolvedValue({
      data: [{ id: "t" }],
      has_more: false,
    });
    await expect(
      planMailboxRegistration(
        { ...input, allowReserved: "Owner's own inbox" },
        ENV,
      ),
    ).rejects.toThrow(/history-authorized/);
  });

  // Each case trips one guard only: the configured address is not named cuso,
  // and the name cuso is tried while another address is configured.
  const AGENT_ENV = { ...ENV, CUSO_EMAIL_FROM: "Agent.One@cmo.test" };
  it.each([
    ["the configured address", "agent.one", /Cuso's address/],
    ["the configured address with a plus tag", "agent.one+x", /Cuso's address/],
    ["the configured address without its dot", "AgentOne", /Cuso's address/],
    ["the name cuso", "cuso", /Cuso's address/],
    ["cuso with a plus tag", "cuso+billing", /Cuso's address/],
    ["cuso with dots", "c.u.s.o", /Cuso's address/],
    ["cuso with a separator", "cu-so_", /Cuso's address/],
    ["a quoted cuso", '"cuso"', /Cuso's address/],
    ["a Cyrillic look-alike", "\u0441uso", /plain ASCII/],
    ["a full-width look-alike", "\uff43uso", /plain ASCII/],
    ["a zero-width character", "cu\u200bso", /plain ASCII/],
  ])(
    "refuses %s with and without a reserved address allowed",
    async (_case, local, message) => {
      mocks.getInbox.mockResolvedValue({
        ...NORMAL_INBOX,
        email_address: `${local}@cmo.test`,
      });
      for (const allowReserved of [null, "Owner's own inbox"])
        await expect(
          planMailboxRegistration({ ...input, allowReserved }, AGENT_ENV),
        ).rejects.toThrow(message);
    },
  );

  it.each([
    ["cuso-inbox", "CUSO-Inbox"],
    ["CUSO-Inbox", "cuso-inbox"],
  ])(
    "refuses Cuso's inbox id %s when %s is configured, before calling Resend",
    async (inboxId, configured) => {
      await expect(
        planMailboxRegistration(
          { ...input, inboxId, allowReserved: "Owner's own inbox" },
          { ...ENV, CUSO_EMAIL_INBOX_ID: configured },
        ),
      ).rejects.toThrow(/Cuso's inbox/);
      expect(mocks.getInbox).not.toHaveBeenCalled();
    },
  );

  it("refuses without a reason", async () => {
    await expect(
      planMailboxRegistration({ ...input, reason: " " }, ENV),
    ).rejects.toThrow(/--reason/);
  });
});

describe("registerMailbox", () => {
  it("refuses when another operator mapped the inbox since the plan", async () => {
    const plan = await planMailboxRegistration(input, ENV);
    mocks.tx.mailbox.create.mockRejectedValue(
      Object.assign(new Error("unique"), { code: "P2002" }),
    );
    await expect(registerMailbox(plan, ENV)).rejects.toThrow(/already mapped/);
  });

  it("writes the ACTIVE Mailbox with its reason and first roster member", async () => {
    mocks.listInboxThreads.mockResolvedValue({
      data: [{ id: "t" }],
      has_more: false,
    });
    const plan = await planMailboxRegistration(
      { ...input, historyAuthorized: "Owner agreed" },
      ENV,
    );
    expect(await registerMailbox(plan, ENV)).toEqual({
      mailboxId: "mailbox-1",
    });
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

  it("shows and records why a reserved address was allowed", async () => {
    const allowed = { ...input, allowReserved: " Owner's own inbox " };
    const ordinary = await planMailboxRegistration(allowed, ENV);
    expect(registrationSummary(ordinary)).not.toContain("RESERVED");
    await registerMailbox(ordinary, ENV);
    expect(
      mocks.tx.mailbox.create.mock.calls[0]?.[0].data.registrationReason,
    ).toBe("Staff pilot for sales");

    mocks.getInbox.mockResolvedValue({
      ...NORMAL_INBOX,
      email_address: "support@cmo.test",
    });
    const plan = await planMailboxRegistration(allowed, ENV);
    expect(registrationSummary(plan)).toContain(
      "RESERVED address, allowed because: Owner's own inbox",
    );
    await registerMailbox(plan, ENV);
    expect(
      mocks.tx.mailbox.create.mock.calls[1]?.[0].data.registrationReason,
    ).toBe(
      "Staff pilot for sales\nReserved address allowed: Owner's own inbox",
    );
  });

  it("rechecks the cap and the verified Member row under locks", async () => {
    const plan = await planMailboxRegistration(input, ENV);
    mocks.tx.mailbox.count.mockResolvedValue(3);
    await expect(registerMailbox(plan, ENV)).rejects.toThrow(/cap/);
    mocks.tx.mailbox.count.mockResolvedValue(0);
    mocks.tx.$queryRaw.mockResolvedValue([]);
    await expect(registerMailbox(plan, ENV)).rejects.toThrow(
      /no longer a verified member/,
    );
    mocks.tx.$queryRaw.mockResolvedValue([
      { id: "user-1", email: "ada@example.com", emailVerified: false },
    ]);
    await expect(registerMailbox(plan, ENV)).rejects.toThrow(
      /no longer a verified member/,
    );
    expect(mocks.tx.mailbox.create).not.toHaveBeenCalled();
  });

  it("locks the people first and asks whether it may still write last, before the insert", async () => {
    const plan = await planMailboxRegistration(input, ENV);
    const recheck = vi.fn().mockRejectedValue(new Error("revoked"));
    await expect(registerMailbox(plan, ENV, recheck)).rejects.toThrow(
      "revoked",
    );
    expect(recheck).toHaveBeenCalledWith(mocks.tx);
    const [sql, , ids] = mocks.tx.$queryRaw.mock.calls[0] ?? [];
    expect(sql.join("?")).toMatch(/ORDER BY "id"\s+FOR SHARE/);
    expect(ids).toEqual(["user-1", "operator-1"]);
    expect(mocks.tx.$queryRaw).toHaveBeenCalledTimes(2);
    const asked = recheck.mock.invocationCallOrder[0] ?? 0;
    for (const read of [mocks.tx.$queryRaw, mocks.tx.mailbox.count])
      expect(Math.max(...read.mock.invocationCallOrder)).toBeLessThan(asked);
    expect(mocks.tx.mailbox.create).not.toHaveBeenCalled();
  });

  it("asks Resend again after the confirmation and refuses mail that arrived meanwhile", async () => {
    const plan = await planMailboxRegistration(input, ENV);
    expect(plan.hasHistory).toBe(false);
    mocks.listInboxThreads.mockResolvedValue({
      data: [{ id: "t" }],
      has_more: false,
    });
    await expect(registerMailbox(plan, ENV)).rejects.toThrow(
      /history-authorized/,
    );
    expect(mocks.tx.mailbox.create).not.toHaveBeenCalled();
  });

  it("refuses when forwarding was turned on while the operator confirmed", async () => {
    const plan = await planMailboxRegistration(input, ENV);
    mocks.getInbox.mockResolvedValue(FORWARDING_INBOX);
    await expect(registerMailbox(plan, ENV)).rejects.toThrow(
      /forwarding is off/,
    );
    expect(mocks.tx.mailbox.create).not.toHaveBeenCalled();
  });
});

describe("the shared Mailbox Resend window", () => {
  it("takes one slot before each operator call to Resend", async () => {
    const plan = await planMailboxRegistration(input, ENV);
    const resendCalls = () =>
      mocks.getInbox.mock.calls.length +
      mocks.getInboxAgent.mock.calls.length +
      mocks.listInboxThreads.mock.calls.length;
    expect(resendCalls()).toBe(3);
    expect(mocks.slot).toHaveBeenCalledTimes(3);
    await registerMailbox(plan, ENV);
    expect(resendCalls()).toBe(6);
    expect(mocks.slot).toHaveBeenCalledTimes(6);
  });

  it("calls Resend no more once the window stays full", async () => {
    mocks.slot.mockResolvedValueOnce(true).mockResolvedValue(false);
    await expect(planMailboxRegistration(input, ENV)).rejects.toThrow(
      /window stayed full/,
    );
    expect(mocks.getInbox).toHaveBeenCalledOnce();
    expect(mocks.getInboxAgent).not.toHaveBeenCalled();
    expect(mocks.listInboxThreads).not.toHaveBeenCalled();
  });
});

describe("parseRegistrationArgs", () => {
  const required = [
    "--inbox",
    "inbox-a",
    "--workspace",
    "ws-1",
    "--member",
    "user-1",
    "--reason",
    "Pilot",
  ];

  it("defaults to reply and takes read", () => {
    expect(parseRegistrationArgs(required).memberAccess).toBe("reply");
    expect(
      parseRegistrationArgs([...required, "--access", "read"]).memberAccess,
    ).toBe("read");
    expect(
      parseRegistrationArgs(["--", ...required, "--access", "reply"])
        .memberAccess,
    ).toBe("reply");
  });

  it.each(["READ", "Read", "read-only", "viewer", "", "reply "])(
    "refuses --access %j before calling Resend",
    (access) => {
      expect(() =>
        parseRegistrationArgs([...required, "--access", access]),
      ).toThrow(/--access must be read or reply/);
      expect(mocks.getInbox).not.toHaveBeenCalled();
    },
  );

  it("takes --allow-reserved with its reason, and is off without it", () => {
    expect(parseRegistrationArgs(required).allowReserved).toBeNull();
    expect(
      parseRegistrationArgs([...required, "--allow-reserved", "Owner's inbox"])
        .allowReserved,
    ).toBe("Owner's inbox");
    expect(() =>
      parseRegistrationArgs([...required, "--allow-reserved"]),
    ).toThrow();
  });

  it("refuses a missing required flag", () => {
    expect(() => parseRegistrationArgs(required.slice(2))).toThrow(
      /are required/,
    );
  });
});
