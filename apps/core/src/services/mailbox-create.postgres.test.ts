/**
 * Creating a Mailbox on a real PostgreSQL with a fake Resend.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/services/mailbox-create.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { forbidden } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { resolveMailboxCaller } from "@/lib/mailbox/access";
import { expectCoreLog } from "@/test/core-log";
import {
  createMailbox,
  type MailboxCreateInput,
  parseReleaseArgs,
  planMailboxRelease,
  releaseMailboxClaim,
  reportStaleMailboxClaims,
} from "./mailbox-create.service";
import { planMailboxRegistration } from "./mailbox-register.service";

const ENV = {
  MAILBOX_DOMAIN: "cmo.test",
  CUSO_EMAIL_INBOX_ID: "cuso-inbox",
  CUSO_EMAIL_FROM: "cuso@cmo.test",
};
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), MAILBOX_DOMAIN: "cmo.test" }),
  };
});

/** Resend's team inboxes, by id, and what goes wrong. */
const resend = vi.hoisted(() => ({
  inboxes: new Map<string, string>(),
  create: vi.fn(),
  slot: vi.fn(),
  read: {} as object,
  agent: {} as object,
  threads: [] as { id: string; folder: string }[],
}));
vi.mock("resend", async () =>
  (await import("@/test-fixtures/mailbox-resend")).fakeResendSdk({
    createInbox: resend.create,
    getInbox: async (id: string) => ({
      id,
      email_address: resend.inboxes.get(id),
      name: "Sales",
      from_name: "Sales",
      receiving_address: null,
      ...resend.read,
    }),
    getInboxAgent: async () => ({
      instructions: null,
      tone: null,
      actions: [],
      ...resend.agent,
    }),
    // As documented: without `folders`, only the Inbox folder.
    listInboxThreads: async ({
      folders = ["inbox"],
    }: {
      folders?: string[];
    }) => ({
      data: resend.threads.filter(({ folder }) => folders.includes(folder)),
      has_more: false,
    }),
  }),
);
vi.mock("@/lib/mailbox/resend-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mailbox/resend-window")>()),
  takeMailboxResendSlot: resend.slot,
}));

const failure = (statusCode: number | null) =>
  Object.assign(new Error("Resend inbox create failed"), { statusCode });

/** Resend as documented: 409 for an address that has an inbox. */
async function resendCreate({ emailAddress }: { emailAddress: string }) {
  if ([...resend.inboxes.values()].includes(emailAddress)) throw failure(409);
  const id = `inbox-${randomUUID()}`;
  resend.inboxes.set(id, emailAddress);
  return { id };
}

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

/** An Organization workspace with one verified member, and a create for it. */
async function fixture() {
  const suffix = randomUUID();
  const user = await prisma.user.create({
    data: {
      name: "Ada",
      email: `mailbox-create-${suffix}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  const organization = await prisma.organization.create({
    data: {
      name: "Mailbox org",
      slug: `mailbox-create-${suffix}`,
      members: { create: { userId: user.id, role: "member" } },
    },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id },
  });
  onTestFinished(async () => {
    await prisma.mailbox.deleteMany({ where: { workspaceId: workspace.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
    await prisma.organization.deleteMany({ where: { id: organization.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
  });
  const input: MailboxCreateInput = {
    localPart: `sales-${suffix}`,
    displayName: "Acme Sales",
    workspaceId: workspace.id,
    memberUserId: user.id,
    memberAccess: "reply",
    reason: "Pilot",
    allowReserved: null,
    operatorUserId: user.id,
  };
  return {
    input,
    address: `sales-${suffix}@cmo.test`,
    rows: () =>
      prisma.mailbox.findMany({
        where: { workspaceId: workspace.id },
        include: { members: true },
        orderBy: { createdAt: "asc" },
      }),
    /** What the first member's browser session may open. */
    caller: () =>
      resolveMailboxCaller(
        {
          actor: "user",
          userId: user.id,
          organizationId: organization.id,
          role: "user",
          authenticationMethod: "session",
        },
        {
          workspaceId: workspace.id,
          userId: null,
          organizationId: organization.id,
        },
      ),
  };
}

const mayWrite = async () => {};
const create = (input: MailboxCreateInput) =>
  createMailbox(input, ENV, mayWrite);
const age = (id: string) =>
  prisma.mailbox.update({
    where: { id },
    data: { createdAt: new Date(Date.now() - 6 * 60_000) },
  });

describe.skipIf(!enabled)("creating a Mailbox", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resend.inboxes.clear();
    resend.create.mockImplementation(resendCreate);
    resend.slot.mockResolvedValue(true);
    resend.read = {};
    resend.agent = {};
    resend.threads = [];
  });

  it("claims the address, creates one inbox and opens it to the first member", async () => {
    const { input, address, rows, caller } = await fixture();
    let during: unknown;
    resend.create.mockImplementation(async (body) => {
      during = [await rows(), await caller()];
      return resendCreate(body);
    });

    const mailbox = await create(input);

    expect(mailbox.address).toBe(address);
    expect(during).toMatchObject([
      [{ state: "PROVISIONING", resendInboxId: null }],
      null,
    ]);
    expect(resend.create).toHaveBeenCalledExactlyOnceWith(
      {
        emailAddress: address,
        name: "Acme Sales",
        fromName: "Acme Sales",
        forwarding: false,
      },
      expect.any(AbortSignal),
    );
    expect(await rows()).toMatchObject([
      {
        id: mailbox.id,
        address,
        displayName: "Acme Sales",
        state: "ACTIVE",
        resendInboxId: [...resend.inboxes.keys()][0],
        createdByUserId: input.operatorUserId,
        registrationReason: "Pilot",
        members: [{ userId: input.memberUserId, access: "reply" }],
      },
    ]);
    expect((await caller())?.mailboxes).toMatchObject([
      { id: mailbox.id, access: "reply" },
    ]);
  });

  it.each([409, 403, 422, 429])(
    "never adopts: a %s from Resend leaves no row and frees the address",
    async (status) => {
      const { input, address, rows } = await fixture();
      if (status === 409) resend.inboxes.set("existing", address);
      else resend.create.mockRejectedValue(failure(status));
      await expect(create(input)).rejects.toThrow(
        status === 409 ? /Connect that inbox instead/ : `status ${status}`,
      );
      expect(await rows()).toEqual([]);
    },
  );

  it("asks Resend for nothing when the window is full", async () => {
    const { input, rows } = await fixture();
    resend.slot.mockResolvedValue(false);
    await expect(create(input)).rejects.toThrow(/window stayed full/);
    expect(resend.create).not.toHaveBeenCalled();
    expect(await rows()).toEqual([]);
  });

  it.each<[string, () => void, RegExp]>([
    [
      "the answer is lost",
      () =>
        resend.create.mockImplementation(async (body) => {
          await resendCreate(body);
          throw failure(null);
        }),
      /did not confirm/,
    ],
    [
      "Resend answers 500",
      () => resend.create.mockRejectedValue(failure(500)),
      /did not confirm/,
    ],
    [
      "the inbox forwards",
      () => {
        resend.read = { receiving_address: "fwd@inbound.resend.test" };
      },
      /forwarding is off/,
    ],
    [
      "the inbox has an agent",
      () => {
        resend.agent = { instructions: "Reply nicely" };
      },
      /agent settings/,
    ],
    [
      "the inbox already holds archived mail",
      () => {
        resend.threads = [{ id: "t", folder: "archive" }];
      },
      /already holds mail/,
    ],
    [
      "the inbox has another address",
      () => {
        resend.read = { email_address: `other-${randomUUID()}@cmo.test` };
      },
      /another address/,
    ],
    [
      "Resend answers with Cuso's inbox",
      () => resend.create.mockResolvedValue({ id: "cuso-inbox" }),
      /Cuso's inbox/,
    ],
  ])(
    "opens nothing and keeps the claim when %s, until an operator releases it",
    async (_case, arrange, message) => {
      const { input, address, rows, caller } = await fixture();
      arrange();
      expectCoreLog("warn", "A new Mailbox was not activated");
      await expect(create(input)).rejects.toThrow(message);
      const [claim] = await rows();
      expect(claim.state).toBe("PROVISIONING");
      expect(await caller()).toBeNull();

      // Asking again never repeats the create.
      await expect(create(input)).rejects.toThrow(/already mapped/);
      expect(resend.create).toHaveBeenCalledOnce();

      // Not while the create may still run.
      await expect(planMailboxRelease(claim.id)).rejects.toThrow(
        /left unfinished/,
      );
      await age(claim.id);
      expectCoreLog("warn", "Mailboxes wait for an operator to release them");
      await expect(reportStaleMailboxClaims()).resolves.toEqual({ stale: 1 });
      expect(await rows()).toMatchObject([{ state: "PROVISIONING" }]);

      await releaseMailboxClaim(await planMailboxRelease(claim.id), "Lost");
      expect(await rows()).toMatchObject([
        {
          state: "CLOSED",
          address: `${address} (released ${claim.id})`,
          resendInboxId: null,
          registrationReason: claim.resendInboxId
            ? `Pilot\nReleased from inbox ${claim.resendInboxId}: Lost`
            : "Pilot\nReleased: Lost",
          closedAt: expect.any(Date),
          members: [],
        },
      ]);
    },
  );

  it("lets an operator connect the inbox of a released claim with every check", async () => {
    const { input, address, rows } = await fixture();
    resend.create.mockImplementation(async (body) => {
      await resendCreate(body);
      throw failure(null);
    });
    expectCoreLog("warn", "A new Mailbox was not activated");
    await expect(create(input)).rejects.toThrow();
    const [claim] = await rows();
    const [inboxId = ""] = resend.inboxes.keys();
    const plan = () =>
      planMailboxRegistration(
        { ...input, inboxId, historyAuthorized: null },
        ENV,
      );
    await expect(plan()).rejects.toThrow(/already mapped/);
    await age(claim.id);
    await releaseMailboxClaim(await planMailboxRelease(claim.id), "Found it");
    resend.read = { receiving_address: "fwd@inbound.resend.test" };
    await expect(plan()).rejects.toThrow(/forwarding is off/);
    resend.read = {};
    await expect(plan()).resolves.toMatchObject({ address });
  });

  it("reports the inbox of a create that finishes after its claim was released, until an operator reconciles it", async () => {
    const { input, rows } = await fixture();
    resend.create.mockImplementation(async (body) => {
      const [claim] = await rows();
      await age(claim.id);
      await releaseMailboxClaim(await planMailboxRelease(claim.id), "Slow");
      return resendCreate(body);
    });
    expectCoreLog("warn", "A new Mailbox was not activated");
    const refusal = await create(input).catch((error: Error) => error.message);
    const [inboxId = ""] = resend.inboxes.keys();
    expect(refusal).toMatch(/was released/);
    expect(refusal).toContain(inboxId);
    const [closed] = await rows();
    expect(closed).toMatchObject({
      state: "CLOSED",
      resendInboxId: inboxId,
      members: [],
    });

    expectCoreLog("warn", "Mailboxes wait for an operator to release them");
    await expect(reportStaleMailboxClaims()).resolves.toEqual({ stale: 1 });
    const plan = await planMailboxRelease(closed.id);
    expect(plan.resendInboxId).toBe(inboxId);
    await releaseMailboxClaim(plan, "Seen");
    const [reconciled] = await rows();
    expect(reconciled).toMatchObject({
      address: closed.address,
      closedAt: closed.closedAt,
      resendInboxId: null,
      registrationReason: `Pilot\nReleased: Slow\nReleased from inbox ${inboxId}: Seen`,
    });
    await expect(reportStaleMailboxClaims()).resolves.toEqual({ stale: 0 });
    // Free to connect, with every check.
    await expect(
      planMailboxRegistration(
        { ...input, inboxId, historyAuthorized: null },
        ENV,
      ),
    ).resolves.toMatchObject({ hasHistory: false });
  });

  it("does not release an inbox the operator was not shown", async () => {
    const { input, rows } = await fixture();
    resend.create.mockRejectedValue(failure(null));
    expectCoreLog("warn", "A new Mailbox was not activated");
    await expect(create(input)).rejects.toThrow();
    const [claim] = await rows();
    await age(claim.id);
    const plan = await planMailboxRelease(claim.id);
    await prisma.mailbox.update({
      where: { id: claim.id },
      data: { resendInboxId: `inbox-${claim.id}` },
    });
    await expect(releaseMailboxClaim(plan, "Lost")).rejects.toThrow(/changed/);
    expect(await rows()).toMatchObject([{ state: "PROVISIONING" }]);
  });

  it("two creates at the cap make one Mailbox and one inbox", async () => {
    const { input, rows } = await fixture();
    for (const n of [1, 2])
      await create({ ...input, localPart: `${input.localPart}-${n}` });
    resend.create.mockClear();
    const both = await Promise.allSettled([
      create({ ...input, localPart: `${input.localPart}-a` }),
      create({ ...input, localPart: `${input.localPart}-b` }),
    ]);
    expect(both.map(({ status }) => status).toSorted()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(resend.create).toHaveBeenCalledOnce();
    expect(await rows()).toHaveLength(3);
  });

  it("two Workspaces that ask for one address get one Mailbox", async () => {
    const [one, other] = [await fixture(), await fixture()];
    const both = await Promise.allSettled([
      create(one.input),
      create({ ...other.input, localPart: one.input.localPart }),
    ]);
    expect(both.map(({ status }) => status).toSorted()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(resend.create).toHaveBeenCalledOnce();
    expect([...(await one.rows()), ...(await other.rows())]).toHaveLength(1);
  });

  it.each([
    ["Cuso's address", "c.uso", /Cuso's address/],
    ["a reserved address without a reason", "billing", /reserved/],
    ["a reserved address with a dot", "bi.lling", /reserved/],
    ["a reserved address with other separators", "mailer_daemon", /reserved/],
  ])("refuses %s before it writes or asks", async (_case, localPart, why) => {
    const { input, rows } = await fixture();
    await expect(create({ ...input, localPart })).rejects.toThrow(why);
    expect(resend.create).not.toHaveBeenCalled();
    expect(await rows()).toEqual([]);
  });

  it("records why a reserved address may be used", async () => {
    const { input, rows } = await fixture();
    await create({ ...input, localPart: "billing", allowReserved: "Ours" });
    expect(await rows()).toMatchObject([
      { registrationReason: "Pilot\nReserved address allowed: Ours" },
    ]);
  });

  /** Refuses from the given check on: 1 the claim, 2 the send, 3 the activation. */
  const demotedAt = (check: number) => {
    let checks = 0;
    return async () => {
      checks += 1;
      if (checks >= check) throw forbidden("Admin access required");
    };
  };

  it("asks Resend for nothing when the admin lost the role after the claim", async () => {
    const { input, rows } = await fixture();
    await expect(createMailbox(input, ENV, demotedAt(2))).rejects.toThrow(
      "Admin access required",
    );
    expect(resend.create).not.toHaveBeenCalled();
    expect(await rows()).toEqual([]);
  });

  it("opens nothing when the admin lost the role while Resend answered", async () => {
    const { input, rows, caller } = await fixture();
    expectCoreLog("warn", "A new Mailbox was not activated");
    await expect(createMailbox(input, ENV, demotedAt(3))).rejects.toThrow(
      /not active: Admin access required/,
    );
    expect(await rows()).toMatchObject([
      {
        state: "PROVISIONING",
        resendInboxId: [...resend.inboxes.keys()][0],
      },
    ]);
    expect(await caller()).toBeNull();
  });

  it("writes and asks nothing when the admin may no longer create", async () => {
    const { input, rows } = await fixture();
    await expect(
      createMailbox(input, ENV, async () => {
        throw new Error("Demoted");
      }),
    ).rejects.toThrow("Demoted");
    expect(resend.create).not.toHaveBeenCalled();
    expect(await rows()).toEqual([]);
  });
});

describe("parseReleaseArgs", () => {
  it("needs the Mailbox and a reason", () => {
    expect(
      parseReleaseArgs(["--", "--reconcile", "m-1", "--reason", " Lost "]),
    ).toEqual({ mailboxId: "m-1", reason: "Lost" });
    expect(() => parseReleaseArgs(["--reconcile", "m-1"])).toThrow(
      /are required/,
    );
  });
});
