/**
 * What a password reset, a sign-out everywhere and a password change end
 * (ADR 0099), through the real `/auth` routes.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/lib/auth-end-access.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { AUTH_CAPTCHA_ACTION, AUTH_CAPTCHA_HEADER } from "@sokosumi/utils";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { TIME } from "@/config/constants";
import { sendEmailInBackground } from "@/helpers/background-email";
import prisma from "@/lib/db/prisma";
import {
  createApiKey,
  createCoreApp,
  createPasswordUser,
  ORIGIN,
  signIn,
} from "@/test-fixtures/core-session";

vi.mock("@/helpers/background-email", () => ({
  sendEmailInBackground: vi.fn(),
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

describe.skipIf(!enabled)("ending a person's access", () => {
  let app: ReturnType<typeof createCoreApp>;
  const userIds: string[] = [];
  const mails = () =>
    vi.mocked(sendEmailInBackground).mock.calls.map(([mail]) => mail);

  beforeAll(() => {
    app = createCoreApp();
  }, 60_000);

  beforeEach(() => {
    vi.mocked(sendEmailInBackground).mockClear();
  });

  afterAll(async () => {
    await prisma.apikey.deleteMany({ where: { referenceId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }, 60_000);

  async function post(path: string, body: object, cookie = "") {
    const captcha = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        Response.json({ success: true, action: AUTH_CAPTCHA_ACTION }),
      );
    try {
      return await app.request(`${ORIGIN}/auth${path}`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          cookie,
          "content-type": "application/json",
          [AUTH_CAPTCHA_HEADER]: "fixture-turnstile-token",
        },
        body: JSON.stringify(body),
      });
    } finally {
      captcha.mockRestore();
    }
  }

  /** A person with an API key, a passkey and a waiting email change. */
  async function person() {
    const user = await createPasswordUser("Ends access");
    userIds.push(user.id);
    const cookie = await signIn(app, user.email);
    await createApiKey(user.id);
    await prisma.passkey.create({
      data: {
        userId: user.id,
        publicKey: "key",
        credentialID: user.id,
        counter: 0,
        deviceType: "singleDevice",
        backedUp: false,
      },
    });
    const newEmail = `new-${user.email}`;
    const asked = await post("/email-change/request", { newEmail }, cookie);
    expect(asked.status).toBe(200);
    return { ...user, cookie, newEmail };
  }

  async function access({ id }: { id: string }) {
    const key = await prisma.apikey.findFirstOrThrow({
      where: { referenceId: id },
    });
    return {
      apiKeyOn: key.enabled,
      passkeys: await prisma.passkey.count({ where: { userId: id } }),
      emailChanges: await prisma.verification.count({
        where: { identifier: `pending-email-change:${id}` },
      }),
    };
  }
  const NOTHING = { apiKeyOn: false, passkeys: 0, emailChanges: 0 };

  it("mails the current address and the new one about an email change", async () => {
    const user = await person();

    expect(mails().map(({ to, tag }) => ({ to, tag }))).toEqual([
      { to: user.email, tag: "email-change-requested" },
      { to: user.newEmail, tag: "verification-email" },
    ]);
  });

  it("ends everything on a sign-out of all other devices, for this person only", async () => {
    const bystander = await person();
    const user = await person();

    const response = await post("/revoke-other-sessions", {}, user.cookie);

    expect(response.status).toBe(200);
    expect(await access(user)).toEqual(NOTHING);
    expect(await access(bystander)).toEqual({
      apiKeyOn: true,
      passkeys: 1,
      emailChanges: 1,
    });
  });

  it("ends everything on a password reset", async () => {
    const user = await person();
    await post("/request-password-reset", { email: user.email });
    const reset = await prisma.verification.findFirstOrThrow({
      where: { identifier: { startsWith: "reset-password:" }, value: user.id },
    });

    const response = await post("/reset-password", {
      newPassword: "another-password-long",
      token: reset.identifier.slice("reset-password:".length),
    });

    expect(response.status).toBe(200);
    expect(await access(user)).toEqual(NOTHING);
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
  });

  it("refuses an email change and a first password from an older sign-in", async () => {
    const user = await person();
    await prisma.account.deleteMany({ where: { userId: user.id } });
    await prisma.session.updateMany({
      where: { userId: user.id },
      data: {
        createdAt: new Date(Date.now() - TIME.SESSION_FRESH_AGE * 1000),
      },
    });

    for (const [path, body] of [
      ["/email-change/request", { newEmail: user.newEmail }],
      ["/set-password", { newPassword: "another-password-long" }],
    ] as const) {
      const response = await post(path, body, user.cookie);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "SESSION_NOT_FRESH",
      });
    }
    expect(await prisma.account.count({ where: { userId: user.id } })).toBe(0);
  });
});
