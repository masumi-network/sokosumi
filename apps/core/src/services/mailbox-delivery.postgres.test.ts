import { randomUUID } from "node:crypto";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import prisma from "@/lib/db/prisma";
import type { MailboxDeliveryProblem } from "@/lib/mailbox/config";
import {
  mailboxComposePauses,
  recordMailboxDeliveryProblem,
} from "./mailbox-delivery.service";
import { recordMailboxSentEmail } from "./mailbox-inbound.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const DAY = 24 * 3_600_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

/** A live Mailbox whose name the strict address parser would refuse. */
async function deliveryFixture() {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({
    data: { name: "Mailbox org", slug: `mailbox-${suffix}` },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId: organization.id },
  });
  const mailbox = await prisma.mailbox.create({
    data: {
      workspaceId: workspace.id,
      address: `sales-${suffix}@cmo.test`,
      displayName: "Sales, Berlin",
      resendInboxId: `inbox-${suffix}`,
      state: "ACTIVE",
      registrationReason: "test",
    },
  });
  onTestFinished(async () => {
    await prisma.mailbox.deleteMany({ where: { id: mailbox.id } });
    await prisma.workspace.deleteMany({ where: { id: workspace.id } });
    await prisma.organization.deleteMany({ where: { id: organization.id } });
  });
  const sender = await prisma.user.create({
    data: {
      name: "Bea",
      email: `bea-${suffix}@mailbox.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  onTestFinished(async () => {
    await prisma.user.deleteMany({ where: { id: sender.id } });
  });
  /** `sentByUserId` null: sent in Resend, known only from its sent event. */
  const send = async (
    direction = "outbound",
    sentByUserId: string | null = sender.id,
  ) => {
    const emailId = `email-${randomUUID()}`;
    await prisma.mailboxEmail.create({
      data: {
        mailboxId: mailbox.id,
        resendEmailId: emailId,
        resendThreadId: "draft:new",
        direction,
        sentByUserId,
        senderCheck: "unchecked",
        receivedAt: new Date(),
      },
    });
    return emailId;
  };
  const report = (
    emailId: string,
    problem: MailboxDeliveryProblem | "delivered",
    createdAt = new Date(),
    from = `Sales, Berlin <${mailbox.address}>`,
    to = `${emailId}@customer.test`,
  ) => recordMailboxDeliveryProblem({ emailId, from, to, problem, createdAt });
  const problemOf = (emailId: string) =>
    prisma.mailboxEmail.findFirst({
      where: { mailboxId: mailbox.id, resendEmailId: emailId },
      select: {
        deliveredAt: true,
        deliveryProblem: true,
        deliveryProblemAt: true,
      },
    });
  const pause = async () =>
    (await mailboxComposePauses(prisma, [mailbox.id])).get(mailbox.id);
  return { mailbox, send, report, problemOf, pause };
}

describe.skipIf(!enabled)("Mailbox delivery problems on PostgreSQL", () => {
  it("keeps the gravest problem, whatever the order and however often it comes", async () => {
    const { send, report, problemOf } = await deliveryFixture();
    const emailId = await send();
    const bouncedAt = daysAgo(2);
    expect(await report(emailId, "failed", daysAgo(3))).toBe("recorded");
    expect(await report(emailId, "bounced", bouncedAt)).toBe("recorded");
    expect(await report(emailId, "bounced")).toBe("duplicate");
    expect(await report(emailId, "suppressed")).toBe("duplicate");
    expect(await problemOf(emailId)).toEqual({
      deliveredAt: null,
      deliveryProblem: "bounced",
      deliveryProblemAt: bouncedAt,
    });
    expect(await report(emailId, "complained")).toBe("recorded");
    expect(await problemOf(emailId)).toMatchObject({
      deliveryProblem: "complained",
    });
  });

  it("shows an email as delivered once, whatever else came before or after", async () => {
    const { send, report, problemOf, pause } = await deliveryFixture();
    const delivered = await send();
    const bounced = await send();
    const deliveredAt = daysAgo(1);
    expect(await report(delivered, "delivered", deliveredAt)).toBe("recorded");
    expect(await report(delivered, "delivered")).toBe("duplicate");
    expect(await problemOf(delivered)).toEqual({
      deliveredAt,
      deliveryProblem: null,
      deliveryProblemAt: null,
    });
    await report(bounced, "bounced");
    expect(await report(bounced, "delivered")).toBe("recorded");
    expect(await report(delivered, "complained")).toBe("recorded");
    expect(await problemOf(bounced)).toMatchObject({
      deliveryProblem: "bounced",
    });
    expect(await problemOf(delivered)).toMatchObject({
      deliveredAt,
      deliveryProblem: "complained",
    });
    expect(await pause()).toMatchObject({ reason: "complained" });
    expect(await report("unsaved", "delivered")).toBe("early");
  });

  it("never says an email sent outside the app was delivered", async () => {
    const { send, report, problemOf } = await deliveryFixture();
    // Its failure can come before Resend's sent event and be given up on.
    const emailId = await send("outbound", null);
    expect(await report(emailId, "delivered")).toBe("duplicate");
    expect(await problemOf(emailId)).toMatchObject({ deliveredAt: null });
    expect(await report(emailId, "bounced")).toBe("recorded");
  });

  it.each(["delivered", "bounced"] as const)(
    "notes no %s on a Mailbox disconnected while the event waited",
    async (event) => {
      const { mailbox, send, report, problemOf } = await deliveryFixture();
      const emailId = await send();
      let outcome: ReturnType<typeof report> | undefined;
      await prisma.$transaction(async (tx) => {
        await tx.mailbox.update({
          where: { id: mailbox.id },
          data: { state: "CLOSING" },
        });
        // The event still sees a live Mailbox, then waits for this lock.
        outcome = report(emailId, event);
        await vi.waitFor(async () => {
          const [waiting] = await prisma.$queryRaw<{ count: bigint }[]>`
            SELECT count(*) FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          expect(waiting?.count).toBeGreaterThan(0n);
        });
      });
      expect(await outcome).toBe("not_mailbox");
      expect(await problemOf(emailId)).toEqual({
        deliveredAt: null,
        deliveryProblem: null,
        deliveryProblemAt: null,
      });
    },
  );

  it("notes nothing for mail Core did not send from that Mailbox", async () => {
    const { mailbox, send, report, problemOf, pause } = await deliveryFixture();
    const other = await deliveryFixture();
    const emailId = await send();
    const received = await send("inbound");
    const old = daysAgo(1);
    expect(
      await report(emailId, "complained", old, "Cuso <cuso@cmo.test>"),
    ).toBe("not_mailbox");
    expect(await other.report(emailId, "complained", old)).toBe("unknown");
    expect(await report(received, "complained", old)).toBe("unknown");
    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: { state: "CLOSING" },
    });
    expect(await report(emailId, "complained", old)).toBe("not_mailbox");
    expect(await problemOf(emailId)).toMatchObject({ deliveryProblem: null });
    expect(await pause()).toBeUndefined();
    expect(await other.pause()).toBeUndefined();
  });

  it("asks again only while the email may still be on its way into Core", async () => {
    const { report } = await deliveryFixture();
    expect(await report("unsaved", "bounced")).toBe("early");
    expect(
      await report("unsaved", "bounced", new Date(Date.now() - 121_000)),
    ).toBe("unknown");
  });

  it("counts a failure that came before its email once Resend retries it", async () => {
    const { mailbox, report, pause } = await deliveryFixture();
    const failedAt = new Date();
    expect(await report("sent-early", "complained", failedAt)).toBe("early");
    expect(
      await prisma.mailboxEmail.count({ where: { mailboxId: mailbox.id } }),
    ).toBe(0);
    await recordMailboxSentEmail({
      inboxId: mailbox.resendInboxId ?? "",
      threadId: "thread-1",
      emailId: "sent-early",
      createdAt: failedAt,
    });
    expect(await report("sent-early", "complained", failedAt)).toBe("recorded");
    expect(await pause()).toMatchObject({ reason: "complained" });
  });

  it("pauses after the third failed address and ends as they age out", async () => {
    const { send, report, pause } = await deliveryFixture();
    for (const days of [6, 1])
      await report(await send(), "bounced", daysAgo(days));
    await report(await send(), "bounced", daysAgo(8));
    expect(await pause()).toBeUndefined();
    const third = daysAgo(5);
    await report(await send(), "bounced", third);
    // The one six days old leaves two behind it.
    const until = (await pause())?.until.getTime() ?? 0;
    expect(Math.round((until - Date.now()) / DAY)).toBe(1);
    // A fresh report lasts longer, so it is the reason shown.
    const reportedAt = daysAgo(0);
    await report(await send(), "complained", reportedAt);
    expect(await pause()).toEqual({
      reason: "complained",
      until: new Date(reportedAt.getTime() + 7 * DAY),
    });
  });

  it("counts each failed address once, by its latest bounce", async () => {
    const { mailbox, send, report, pause } = await deliveryFixture();
    const bounce = async (to: string, days: number) =>
      report(await send(), "bounced", daysAgo(days), mailbox.address, to);
    await bounce("ann@customer.test", 6);
    await bounce("Ann@Customer.test", 5);
    await bounce("Ann <ann@customer.test>", 4);
    expect(await pause()).toBeUndefined();
    await bounce("bob@customer.test", 1);
    expect(await pause()).toBeUndefined();
    await bounce("cy@customer.test", 2);
    // Ann's latest is the oldest of the three.
    const until = (await pause())?.until.getTime() ?? 0;
    expect(Math.round((until - Date.now()) / DAY)).toBe(3);
    const rows = await prisma.mailboxEmail.findMany({
      where: { mailboxId: mailbox.id },
      select: { deliveryProblemRecipient: true },
    });
    expect(new Set(rows.map((row) => row.deliveryProblemRecipient)).size).toBe(
      3,
    );
    expect(JSON.stringify(rows)).not.toMatch(/customer/i);
  });

  it("stores no problem the app does not know", async () => {
    const { send } = await deliveryFixture();
    const emailId = await send();
    await expect(
      prisma.mailboxEmail.updateMany({
        where: { resendEmailId: emailId },
        data: { deliveryProblem: "opened", deliveryProblemAt: new Date() },
      }),
    ).rejects.toThrow("mailbox_email_delivery_problem_check");
  });
});
