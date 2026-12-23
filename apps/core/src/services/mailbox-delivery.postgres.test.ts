import { randomUUID } from "node:crypto";
import { describe, expect, it, onTestFinished } from "vitest";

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
  const send = async (direction = "outbound") => {
    const emailId = `email-${randomUUID()}`;
    await prisma.mailboxEmail.create({
      data: {
        mailboxId: mailbox.id,
        resendEmailId: emailId,
        resendThreadId: "draft:new",
        direction,
        senderCheck: "unchecked",
        receivedAt: new Date(),
      },
    });
    return emailId;
  };
  const report = (
    emailId: string,
    problem: MailboxDeliveryProblem,
    createdAt = new Date(),
    from = `Sales, Berlin <${mailbox.address}>`,
    ...to: string[]
  ) =>
    recordMailboxDeliveryProblem({
      emailId,
      from,
      to: to.length > 0 ? to : [`${emailId}@customer.test`],
      problem,
      createdAt,
    });
  const sentEvent = (emailId: string) =>
    recordMailboxSentEmail({
      inboxId: mailbox.resendInboxId ?? "",
      threadId: "thread-1",
      emailId,
      createdAt: new Date(),
    });
  const problemOf = (emailId: string) =>
    prisma.mailboxEmail.findFirst({
      where: { mailboxId: mailbox.id, resendEmailId: emailId },
      select: { deliveryProblem: true, deliveryProblemAt: true },
    });
  const pause = async () =>
    (await mailboxComposePauses(prisma, [mailbox.id])).get(mailbox.id);
  return { mailbox, send, report, sentEvent, problemOf, pause };
}

describe.skipIf(!enabled)("Mailbox delivery problems on PostgreSQL", () => {
  it("keeps the gravest problem, whatever the order and however often it comes", async () => {
    const { send, report, problemOf } = await deliveryFixture();
    const emailId = await send();
    const bouncedAt = daysAgo(2);
    expect(await report(emailId, "failed", daysAgo(3))).toBe("recorded");
    expect(await report(emailId, "bounced", bouncedAt)).toBe("recorded");
    await report(emailId, "bounced");
    await report(emailId, "suppressed");
    expect(await problemOf(emailId)).toEqual({
      deliveryProblem: "bounced",
      deliveryProblemAt: bouncedAt,
    });
    expect(await report(emailId, "complained")).toBe("recorded");
    expect(await problemOf(emailId)).toMatchObject({
      deliveryProblem: "complained",
    });
  });

  it("notes nothing for mail Core did not send from that Mailbox", async () => {
    const { mailbox, send, report, problemOf, pause } = await deliveryFixture();
    const other = await deliveryFixture();
    const emailId = await send();
    const received = await send("inbound");
    const old = daysAgo(1);
    expect(
      await report(emailId, "complained", old, "Cuso <cuso@cmo.test>"),
    ).toBe("not_mailbox");
    expect(await other.report(emailId, "complained", old)).toBe("early");
    expect(await report(received, "complained", old)).toBe("early");
    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: { state: "CLOSING" },
    });
    expect(await report(emailId, "complained", old)).toBe("not_mailbox");
    expect(await problemOf(emailId)).toMatchObject({ deliveryProblem: null });
    expect(await pause()).toBeUndefined();
    expect(await other.pause()).toBeUndefined();
  });

  it("keeps a failure that comes long before its email and counts it then", async () => {
    const { report, sentEvent, problemOf, pause } = await deliveryFixture();
    const at = new Date(Date.now() - 6 * 60_000);
    expect(await report("late-1", "failed", at)).toBe("early");
    expect(await report("late-1", "complained", at)).toBe("early");
    expect(await pause()).toBeUndefined();
    await sentEvent("another");
    expect(await pause()).toBeUndefined();
    await sentEvent("late-1");
    expect(await problemOf("late-1")).toEqual({
      deliveryProblem: "complained",
      deliveryProblemAt: at,
    });
    expect(await pause()).toMatchObject({ reason: "complained" });
  });

  it("counts every address of one email, in one event or in several", async () => {
    const { mailbox, send, report, pause } = await deliveryFixture();
    const emailId = await send();
    const bounce = (...to: string[]) =>
      report(emailId, "bounced", new Date(), mailbox.address, ...to);
    await bounce("ann@customer.test");
    await bounce("ann@customer.test");
    await bounce("bob@customer.test", "Ann@customer.test");
    expect(await pause()).toBeUndefined();
    await bounce("cy@customer.test");
    expect(await pause()).toMatchObject({ reason: "bounced" });
  });

  it("leaves nothing in a Mailbox that closed", async () => {
    const { mailbox, report } = await deliveryFixture();
    await prisma.mailbox.update({
      where: { id: mailbox.id },
      data: { state: "CLOSED" },
    });
    expect(await report("late-1", "bounced")).toBe("not_mailbox");
    expect(
      await prisma.mailboxEmail.count({ where: { mailboxId: mailbox.id } }),
    ).toBe(0);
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
