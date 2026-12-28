/**
 * Real-Postgres proof of Patrick's welcome (docs/features/cmo-recovery-emails.md):
 * a person who just signed up through CMO gets it once across two sweeps, from
 * patrick@, on a NO_REPLY row, and a Sokosumi sign-up, an older sign-up or an
 * unverified address gets none.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/cmo-welcome-email.postgres.test.ts
 *
 * The sign-up filter and the one row per person are database facts that
 * mocked Prisma cannot show. Resend is stubbed.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/lib/db/prisma";
import { sendCmoWelcomeEmails } from "@/services/cmo-welcome-email.service";
import { expectCoreLog } from "@/test/core-log";

const m = vi.hoisted(() => ({ sendEmail: vi.fn() }));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      RESEND_INBOUND_WEBHOOK_SECRET: "whsec_test",
      CUSO_EMAIL_FROM: "cuso@sandbox.cmo.xyz",
      CUSO_EMAIL_INBOX_ID: "1d6d290f-2aca-4de9-86ea-e9e83c8e4964",
    }),
  };
});
vi.mock("@/clients/email.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/email.client")>()),
  sendEmail: m.sendEmail,
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

/** 03:00 UTC: the welcome waits for no daytime. */
const NOW = new Date("2027-01-14T03:00:00Z");
const JUST_NOW = new Date("2027-01-14T02:55:00Z");
const YESTERDAY = new Date("2027-01-13T03:00:00Z");

const seeded: string[] = [];

async function seedSignUp(
  origin: string,
  signedUpAt = JUST_NOW,
  emailVerified = true,
): Promise<string> {
  const userId = `welcome-${randomUUID().slice(0, 8)}`;
  await prisma.user.create({
    data: {
      id: userId,
      name: "Welcome",
      email: `${userId}@example.test`,
      emailVerified,
      createdAt: signedUpAt,
      updatedAt: signedUpAt,
    },
  });
  seeded.push(userId);
  await prisma.signUpContext.create({
    data: { userId, origin, createdAt: signedUpAt },
  });
  return userId;
}

describe.runIf(enabled)("Patrick's welcome on PostgreSQL", () => {
  beforeEach(() => {
    m.sendEmail.mockReset();
    m.sendEmail.mockResolvedValue({ id: `re_${randomUUID()}` });
  });

  afterEach(async () => {
    await prisma.user.deleteMany({ where: { id: { in: seeded } } });
    seeded.length = 0;
  });

  it("welcomes a new CMO sign-up once across two sweeps, from patrick@", async () => {
    const cmo = await seedSignUp("cmo");
    const sokosumi = await seedSignUp("sokosumi");
    const older = await seedSignUp("cmo", YESTERDAY);
    const unverified = await seedSignUp("cmo", JUST_NOW, false);
    const run = { shouldContinue: () => true, now: NOW };

    expect(await sendCmoWelcomeEmails(run)).toEqual({ sent: 1, failed: 0 });
    expect(await sendCmoWelcomeEmails(run)).toEqual({ sent: 0, failed: 0 });

    expect(m.sendEmail).toHaveBeenCalledTimes(1);
    expect(m.sendEmail.mock.calls[0]?.[0]).toMatchObject({
      from: "Patrick <patrick@sandbox.cmo.xyz>",
      to: `${cmo}@example.test`,
      subject: "Welcome to CMO.XYZ",
      idempotencyKey: `cmo-welcome:${cmo}`,
    });
    const rows = await prisma.cusoEmailThread.findMany({
      where: { userId: { in: [cmo, sokosumi, older, unverified] } },
      select: { userId: true, state: true, askKey: true, askEmailId: true },
    });
    expect(rows).toEqual([
      {
        userId: cmo,
        state: "NO_REPLY",
        askKey: "welcome",
        askEmailId: expect.stringMatching(/^re_/),
      },
    ]);
  });

  it("frees the row when Resend fails, so the next sweep sends it", async () => {
    const cmo = await seedSignUp("cmo");
    const run = { shouldContinue: () => true, now: NOW };
    m.sendEmail.mockRejectedValueOnce(new Error("resend down"));
    expectCoreLog("warn", "Could not send Patrick's welcome email");

    expect(await sendCmoWelcomeEmails(run)).toEqual({ sent: 0, failed: 1 });
    expect(await prisma.cusoEmailThread.count({ where: { userId: cmo } })).toBe(
      0,
    );
    expect(await sendCmoWelcomeEmails(run)).toEqual({ sent: 1, failed: 0 });
  });

  it("sends once when two sweeps race on separate connections", async () => {
    const cmo = await seedSignUp("cmo");
    const run = { shouldContinue: () => true, now: NOW };

    const results = await Promise.all([
      sendCmoWelcomeEmails(run),
      sendCmoWelcomeEmails(run),
    ]);

    expect(results.reduce((sent, r) => sent + r.sent, 0)).toBe(1);
    expect(m.sendEmail).toHaveBeenCalledTimes(1);
    expect(await prisma.cusoEmailThread.count({ where: { userId: cmo } })).toBe(
      1,
    );
  });

  it("never welcomes someone email A already reached", async () => {
    const cmo = await seedSignUp("cmo");
    await prisma.cusoEmailThread.create({
      data: { userId: cmo, state: "NO_REPLY", askKey: "recovery:a:1:x" },
    });

    expect(
      await sendCmoWelcomeEmails({ shouldContinue: () => true, now: NOW }),
    ).toEqual({ sent: 0, failed: 0 });
    expect(m.sendEmail).not.toHaveBeenCalled();
  });
});
