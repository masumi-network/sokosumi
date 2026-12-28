/**
 * Real-Postgres proof of recovery email A (docs/features/cmo-recovery-emails.md):
 * a person who signed up through CMO and never hired gets the 1st email once
 * across two sweeps, on a NO_REPLY row with no inbox, and a Sokosumi sign-up
 * gets none.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/cmo-signup-recovery.postgres.test.ts
 *
 * The sign-up filter and the nullable inbox are database facts that mocked
 * Prisma cannot show. Resend, Redis and the hire allowlist are stubbed.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMO_RECOVERY_LAUNCH_AT } from "@/lib/cuso-email/recovery";
import prisma from "@/lib/db/prisma";
import { sendCmoSignupRecoveryEmails } from "@/services/cuso-email-asks.service";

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
      CMO_APP_BASE_URL: "https://app.cmo.example",
      BETTER_AUTH_SECRET: "test-secret-that-is-long-enough",
    }),
  };
});
vi.mock("@/clients/email.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/email.client")>()),
  sendEmail: m.sendEmail,
}));
vi.mock("@/lib/cuso-email/limits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cuso-email/limits")>()),
  claimAskEmail: async () => true,
}));
vi.mock("@/services/cmo-hiring.service", () => ({
  mayHireCuso: async () => true,
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

/** 12:00 UTC: daytime for A, two hours after the sign-ups below. */
const NOW = new Date("2027-01-14T12:00:00Z");
const SIGNED_UP = new Date("2027-01-14T10:00:00Z");

const seeded: string[] = [];

async function seedSignUp(
  origin: string,
  signedUpAt = SIGNED_UP,
): Promise<string> {
  const userId = `signup-recovery-${randomUUID().slice(0, 8)}`;
  await prisma.user.create({
    data: {
      id: userId,
      name: "Sign-up Recovery",
      email: `${userId}@example.test`,
      emailVerified: true,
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

describe.runIf(enabled)("recovery email A on PostgreSQL", () => {
  beforeEach(() => {
    m.sendEmail.mockReset();
    m.sendEmail.mockResolvedValue({ id: `re_${randomUUID()}` });
  });

  afterEach(async () => {
    await prisma.user.deleteMany({ where: { id: { in: seeded } } });
    seeded.length = 0;
  });

  it("emails a CMO sign-up once across two sweeps, on a NO_REPLY row", async () => {
    const cmo = await seedSignUp("cmo");
    const sokosumi = await seedSignUp("sokosumi");
    const run = { shouldContinue: () => true, now: NOW };

    await sendCmoSignupRecoveryEmails(run);
    await sendCmoSignupRecoveryEmails(run);

    const recipients = m.sendEmail.mock.calls.map(([input]) => input.to);
    expect(
      recipients.filter((to) => to === `${cmo}@example.test`),
    ).toHaveLength(1);
    expect(recipients).not.toContain(`${sokosumi}@example.test`);
    const rows = await prisma.cusoEmailThread.findMany({
      where: { userId: { in: [cmo, sokosumi] } },
      select: {
        userId: true,
        state: true,
        resendInboxId: true,
        resendThreadId: true,
        askKey: true,
        askEmailId: true,
      },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: cmo,
      state: "NO_REPLY",
      resendInboxId: null,
      resendThreadId: null,
      askKey: expect.stringMatching(/^recovery:a:1:/),
      askEmailId: expect.stringMatching(/^re_/),
    });
  });

  it("emails nobody who signed up before launch", async () => {
    const hour = 60 * 60_000;
    // 12:00 UTC on launch day: A's 1st is due for a sign-up two hours before.
    const now = new Date(CMO_RECOVERY_LAUNCH_AT.getTime() + 12 * hour);
    const before = await seedSignUp(
      "cmo",
      new Date(CMO_RECOVERY_LAUNCH_AT.getTime() - 2 * hour),
    );
    const after = await seedSignUp(
      "cmo",
      new Date(CMO_RECOVERY_LAUNCH_AT.getTime() + 10 * hour),
    );

    await sendCmoSignupRecoveryEmails({ shouldContinue: () => true, now });

    const recipients = m.sendEmail.mock.calls.map(([input]) => input.to);
    expect(recipients).toContain(`${after}@example.test`);
    expect(recipients).not.toContain(`${before}@example.test`);
  });
});
