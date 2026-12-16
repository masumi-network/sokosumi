import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  getCurrentAdapter,
  runWithTransaction,
} from "@better-auth/core/context";
import { AUTH_CAPTCHA_ACTION, AUTH_CAPTCHA_HEADER } from "@sokosumi/utils";
import type { User } from "better-auth";
import { hashPassword } from "better-auth/crypto";
import type { Organization } from "better-auth/plugins/organization";
import { Hono } from "hono";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { auth } from "@/lib/auth";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { NETWORKS } from "@/lib/network";
import { USER_API_KEY_PREFIXES } from "@/lib/user-api-key";
import { type AuthVariables, authMiddleware } from "@/middleware/auth";
import mountCoworkerKeyCreate from "@/routes/v1/coworkers/[id]/api-keys/post";
import mountCoworkerEvents from "@/routes/v1/coworkers/me/events/get";
import { mountSokoBotApiKeyRoutes } from "@/routes/v1/soko-bots/api-keys";
import { causeMessage, expectCoreLog } from "@/test/core-log";
import { envDefaults } from "@/test/env-defaults";
import { onSplitLayout } from "@/test/split-layout";

const {
  stripeClientCreateUserCustomerMock,
  webhookServiceCallAccountCreatedMock,
  webhookServiceCallUserWebhookMock,
} = vi.hoisted(() => ({
  stripeClientCreateUserCustomerMock: vi.fn(),
  webhookServiceCallAccountCreatedMock: vi.fn(),
  webhookServiceCallUserWebhookMock: vi.fn(),
}));

vi.hoisted(() => {
  vi.stubEnv("NETWORK", "Mainnet");
  vi.stubEnv("NETWORK_PREPROD_ENABLED", "false");
});

vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
}));

vi.mock("@/helpers/background-email", () => ({
  sendEmailInBackground: vi.fn(),
}));

const rateLimitRedis = vi.hoisted(() => vi.fn());
vi.mock("@/lib/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/redis")>()),
  getRedisRateLimitClient: rateLimitRedis,
}));

vi.mock("@/clients/stripe.client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/clients/stripe.client")>();
  return {
    ...actual,
    stripeClient: {
      ...actual.stripeClient,
      createUserCustomer: stripeClientCreateUserCustomerMock,
    },
  };
});
vi.mock("@/services/webhook.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/webhook.service")>();
  return {
    ...actual,
    webhookService: {
      ...actual.webhookService,
      callAccountCreated: webhookServiceCallAccountCreatedMock,
      callUserWebhook: webhookServiceCallUserWebhookMock,
    },
  };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const origin = "https://example.com";
const passwordEmail = `password-${randomUUID()}@example.test`;
const googleEmail = `google-${randomUUID()}@example.test`;
const otpEmail = `otp-${randomUUID()}@example.test`;
const apiKeyUserId = randomUUID();
const apiKeyEmail = `api-key-${apiKeyUserId}@example.test`;
const apiKeyPassword = "fixture-api-key-password";
const captchaHeaders = { [AUTH_CAPTCHA_HEADER]: "fixture-turnstile-token" };
const SETUP_TIMEOUT = 60_000;

function passCaptcha() {
  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () =>
      Response.json({ success: true, action: AUTH_CAPTCHA_ACTION }),
    );
}

function post(
  path: string,
  body: object,
  headers: Record<string, string> = {},
  instance = auth,
) {
  return instance.handler(
    new Request(`${origin}/auth${path}`, {
      method: "POST",
      headers: { origin, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );
}

async function createApiKeyUser({
  id,
  email,
  name,
  role,
  preprodEnabled = false,
}: {
  id: string;
  email: string;
  name: string;
  role: string;
  preprodEnabled?: boolean;
}) {
  await prisma.user.create({
    data: {
      id,
      email,
      name,
      role,
      preprodEnabled,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      accounts: {
        create: {
          accountId: id,
          providerId: "credential",
          password: await hashPassword(apiKeyPassword),
        },
      },
    },
  });
}

async function signInApiKeyUser(instance = auth, email = apiKeyEmail) {
  const captcha = passCaptcha();
  const signedIn = await post(
    "/sign-in/email",
    { email, password: apiKeyPassword },
    captchaHeaders,
    instance,
  ).finally(() => captcha.mockRestore());
  expect(signedIn.status).toBe(200);
  return signedIn.headers
    .getSetCookie()
    .map((header) => header.split(";", 1)[0])
    .join("; ");
}

function listApiKeys(cookie: string, instance = auth) {
  return instance.handler(
    new Request(`${origin}/auth/api-key/list`, { headers: { cookie } }),
  );
}

async function expectCreateRefused(
  userId: string,
  cookie: string,
  body: object,
  status: number,
  error: object,
  instance = auth,
) {
  const where = { referenceId: userId };
  const count = await prisma.apikey.count({ where });
  const response = await post("/api-key/create", body, { cookie }, instance);
  expect(await prisma.apikey.count({ where })).toBe(count);
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject(error);
}

function requestWithKey(
  key: string,
  verify = authMiddleware,
  onReached?: () => void,
) {
  const app = new Hono<{ Variables: AuthVariables }>();
  app.onError(errorHandler);
  app.use("*", verify);
  app.get("/", (c) => {
    onReached?.();
    return c.json(c.var.authContext);
  });
  return app.request("/", { headers: { authorization: `Bearer ${key}` } });
}

function keyHash(key: string) {
  return createHash("sha256").update(key).digest("base64url");
}

beforeEach(() => {
  stripeClientCreateUserCustomerMock.mockResolvedValue({});
  webhookServiceCallAccountCreatedMock.mockResolvedValue(undefined);
  webhookServiceCallUserWebhookMock.mockResolvedValue(undefined);
});

describe.runIf(enabled)("Core Better Auth with PostgreSQL", () => {
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await prisma.apikey.deleteMany({ where: { referenceId: apiKeyUserId } });
    await prisma.verification.deleteMany({
      where: { identifier: { endsWith: otpEmail } },
    });
    await prisma.user.deleteMany({
      where: {
        email: { in: [passwordEmail, googleEmail, otpEmail, apiKeyEmail] },
      },
    });
    await prisma.$disconnect();
    vi.unstubAllEnvs();
  });

  it("creates a session with membership visible only inside its auth transaction", async () => {
    const { adapter, internalAdapter } = await auth.$context;
    const rollback = new Error("roll back the fixture");
    await expect(
      runWithTransaction(adapter, async () => {
        const db = await getCurrentAdapter(adapter);
        const now = new Date();
        const slug = randomUUID();
        const user = await db.create<User>({
          model: "user",
          data: {
            name: "Session fixture",
            email: `${slug}@example.test`,
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
          },
        });
        const org = await db.create<Organization>({
          model: "organization",
          data: { name: "Session fixture", slug, createdAt: now },
        });
        await db.create({
          model: "member",
          data: {
            userId: user.id,
            organizationId: org.id,
            role: "member",
            createdAt: now,
          },
        });
        const session = await internalAdapter.createSession(user.id);
        expect(session).toMatchObject({ activeOrganizationId: org.id });
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("signs in with email and password through the real adapter", async () => {
    const password = "fixture-password-long";
    const userId = randomUUID();
    await prisma.user.create({
      data: {
        id: userId,
        name: "Password Fixture",
        email: passwordEmail,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        accounts: {
          create: {
            accountId: userId,
            providerId: "credential",
            password: await hashPassword(password),
          },
        },
      },
    });
    const verify = passCaptcha();

    const response = await post(
      "/sign-in/email",
      { email: passwordEmail, password },
      captchaHeaders,
    );

    expect(verify).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(200);
    expect(
      response.headers
        .getSetCookie()
        .some((cookie) => cookie.includes("session_token=")),
    ).toBe(true);
    expect(await prisma.session.count({ where: { userId } })).toBe(1);
  });

  it("persists a Google OAuth callback without optional profile claims", async () => {
    // Replace the provider's network calls. Core still handles OAuth state,
    // the callback, profile mapping, session hooks and Prisma writes.
    const { socialProviders } = await auth.$context;
    const google = socialProviders.find((provider) => provider.id === "google");
    if (!google) throw new Error("Missing Google provider");
    const subject = randomUUID();
    vi.spyOn(google, "validateAuthorizationCode").mockResolvedValueOnce({
      accessToken: "fixture-access-token",
      scopes: ["openid", "email"],
    });
    vi.spyOn(google, "getUserInfo").mockResolvedValueOnce({
      user: { name: "Google Fixture", email: googleEmail, emailVerified: true },
      data: { sub: subject, name: "Google Fixture" },
    });
    const landing = `${origin}/account`;
    const started = await post("/sign-in/social", {
      provider: "google",
      callbackURL: landing,
    });
    expect(started.status).toBe(200);
    const authorization = new URL((await started.json()).url);
    const state = authorization.searchParams.get("state");
    const redirectUri = authorization.searchParams.get("redirect_uri");
    if (!state || !redirectUri)
      throw new Error("Missing OAuth state or redirect URI");
    const callback = new URL(redirectUri);
    callback.searchParams.set("code", "fixture-code");
    callback.searchParams.set("state", state);
    const cookie = started.headers
      .getSetCookie()
      .map((header) => header.split(";", 1)[0])
      .join("; ");

    const response = await auth.handler(
      new Request(callback, {
        headers: { cookie, accept: "text/html", "sec-fetch-mode": "navigate" },
      }),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(landing);
    expect(
      response.headers
        .getSetCookie()
        .some((cookie) => cookie.includes("session_token=")),
    ).toBe(true);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: googleEmail },
      include: { accounts: true, sessions: true },
    });
    expect(user).toMatchObject({
      firstName: null,
      lastName: null,
      image: null,
      accounts: [
        expect.objectContaining({ providerId: "google", accountId: subject }),
      ],
      sessions: [expect.objectContaining({ userId: user.id })],
    });
  });

  it("accepts only one concurrent send with a signup captcha pass", async () => {
    const verify = passCaptcha();
    const email = `otp-pass-${randomUUID()}@example.test`;
    try {
      const status = await post(
        "/sign-up/email-status",
        { email },
        captchaHeaders,
      );
      expect(status.status).toBe(200);
      const { captchaPass } = await status.json();
      const send = () =>
        post(
          "/email-otp/send-verification-otp",
          { email, type: "sign-in" },
          { [AUTH_CAPTCHA_HEADER]: captchaPass },
        );

      const responses = await Promise.all([send(), send()]);

      expect(responses.map((response) => response.status).sort()).toEqual([
        200, 403,
      ]);
      expect(verify).toHaveBeenCalledTimes(1);
    } finally {
      await prisma.verification.deleteMany({
        where: { OR: [{ identifier: { endsWith: email } }, { value: email }] },
      });
    }
  });

  it("creates a verified user and session with an emailed code", async () => {
    passCaptcha();
    const lines: string[] = [];
    const output = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        if (typeof chunk === "string") lines.push(chunk);
        return true;
      });
    const sent = await post(
      "/email-otp/send-verification-otp",
      { email: otpEmail, type: "sign-in" },
      captchaHeaders,
    ).finally(() => output.mockRestore());
    expect(sent.status).toBe(200);
    const prefix = `[email code] ${otpEmail}: `;
    const otp = lines
      .find((line) => line.startsWith(prefix))
      ?.slice(prefix.length)
      .trim();
    if (!otp || !/^\d{6}$/.test(otp))
      throw new Error("Missing development email code");

    const response = await post("/sign-in/email-otp", {
      email: otpEmail,
      otp,
      firstName: "Email",
      lastName: "Fixture",
      password: "fixture-password-long",
      termsAccepted: true,
    });
    expect(response.status).toBe(200);
    expect(
      response.headers
        .getSetCookie()
        .some((cookie) => cookie.includes("session_token=")),
    ).toBe(true);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: otpEmail },
      include: { accounts: true, sessions: true },
    });
    expect(user).toMatchObject({
      emailVerified: true,
      termsAccepted: true,
      accounts: [expect.objectContaining({ providerId: "credential" })],
      sessions: [expect.objectContaining({ userId: user.id })],
    });
  });

  describe("API keys", () => {
    let cookie: string;

    beforeAll(async () => {
      await createApiKeyUser({
        id: apiKeyUserId,
        name: "API Key Fixture",
        email: apiKeyEmail,
        role: "admin",
      });
      cookie = await signInApiKeyUser();
    }, SETUP_TIMEOUT);

    it.each([...Object.values(USER_API_KEY_PREFIXES), "custom_", "", null, 0])(
      "refuses a caller-supplied prefix %j without writing a row",
      async (prefix) => {
        await expectCreateRefused(
          apiKeyUserId,
          cookie,
          { name: "Rejected key", prefix },
          400,
          { message: "The API key prefix is set by the server." },
        );
      },
    );

    it("refuses a caller-supplied prefix alongside a Network", async () => {
      await expectCreateRefused(
        apiKeyUserId,
        cookie,
        { name: "Rejected key", prefix: "custom_", network: "preprod" },
        400,
        { message: "The API key prefix is set by the server." },
      );
    });

    it.each(
      ["unknown", "Mainnet", "", null, 0, false, ["preprod"]].map(
        (network) => ({ network }),
      ),
    )(
      "refuses an invalid Network in %j without writing a row",
      async ({ network }) => {
        await expectCreateRefused(
          apiKeyUserId,
          cookie,
          { name: "Rejected key", network },
          400,
          { message: "Network must be mainnet or preprod." },
        );
      },
    );

    it("refuses Preprod while switched off, even for an admin", async () => {
      await expectCreateRefused(
        apiKeyUserId,
        cookie,
        { name: "Rejected key", network: "preprod" },
        403,
        { kind: "preprod_off" },
      );
    });

    it("authenticates previously stored keys and lists the Network from the stored prefix", async () => {
      const suffix = "a".repeat(64);
      const fixtures = [
        { prefix: null, network: "mainnet" },
        ...NETWORKS.map((network) => ({
          prefix: USER_API_KEY_PREFIXES[network],
          network,
        })),
        { prefix: "custom_", network: "mainnet" },
      ];
      const rows = [];
      for (const { prefix, network } of fixtures) {
        const key = `${prefix ?? ""}${suffix}`;
        const row = await prisma.apikey.create({
          data: {
            prefix,
            key: keyHash(key),
            start: key.slice(0, (prefix?.length ?? 0) + 6),
            referenceId: apiKeyUserId,
            enabled: true,
            rateLimitEnabled: false,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        });
        rows.push({ id: row.id, prefix, start: row.start, network });

        let reached = false;
        const accepted = await requestWithKey(key, authMiddleware, () => {
          reached = true;
        });
        if (network === "preprod") {
          expect(accepted.status).toBe(403);
          expect(await accepted.json()).toMatchObject({
            kind: "preprod_off",
            message: "Preprod is switched off",
          });
          expect(reached).toBe(false);

          vi.stubEnv("NETWORK", "Preprod");
          vi.resetModules();
          try {
            const { authMiddleware: preprodDeploymentAuth } = await import(
              "@/middleware/auth"
            );
            const preprodAccepted = await requestWithKey(
              key,
              preprodDeploymentAuth,
            );
            expect(preprodAccepted.status).toBe(200);
            expect(await preprodAccepted.json()).toEqual({
              actor: "user",
              userId: apiKeyUserId,
              organizationId: null,
              role: "admin",
              authenticationMethod: "api_key",
            });
          } finally {
            vi.stubEnv("NETWORK", "Mainnet");
            vi.resetModules();
          }
        } else {
          expect(accepted.status).toBe(200);
          expect(await accepted.json()).toMatchObject({
            actor: "user",
            userId: apiKeyUserId,
            authenticationMethod: "api_key",
          });
        }
      }

      const { NETWORK: _defaultNetwork, ...withoutNetwork } = envDefaults;
      const tsxCli = fileURLToPath(
        new URL("../../node_modules/tsx/dist/cli.mjs", import.meta.url),
      );
      const probeScript = [
        'import { Hono } from "hono";',
        'import { getEnv } from "@/config/env";',
        'import { errorHandler } from "@/helpers/error-handler";',
        'import prisma from "@/lib/db/prisma";',
        'import { authMiddleware } from "@/middleware/auth";',
        "(async () => {",
        "  const env = getEnv();",
        '  const keys = JSON.parse(process.env.PROBE_KEYS ?? "[]");',
        "  const results = [];",
        "  for (const { prefix, network, key } of keys) {",
        "    let reached = false;",
        '    const check = new Hono(); check.onError(errorHandler); check.use("*", authMiddleware);',
        '    check.get("/", (c) => { reached = true; return c.json(c.get("authContext")); });',
        '    const res = await check.request("http://localhost/", { headers: { authorization: `Bearer ${key}` } });',
        "    results.push({ prefix, network, status: res.status, reached, body: await res.json() });",
        "  }",
        "  await prisma.$disconnect();",
        '  process.stdout.write(`PROBE_RESULT:${JSON.stringify({ hasNetworkEnv: "NETWORK" in process.env, network: env.NETWORK, configuredNetwork: env.configuredNetwork ?? null, results })}\\n`);',
        "})().catch((err) => { process.stderr.write(String(err)); process.exit(1); });",
      ].join(" ");
      const absentProbe = await new Promise<{
        code: number | null;
        output: string;
      }>((resolve) => {
        const child = spawn(process.execPath, [tsxCli, "-e", probeScript], {
          cwd: fileURLToPath(new URL("../..", import.meta.url)),
          env: {
            PATH: process.env.PATH ?? "",
            ...withoutNetwork,
            NODE_ENV: "production",
            SOKO_BOT_RUNTIME_ADAPTER: "in-process",
            DATABASE_URL: process.env.DATABASE_URL ?? "",
            ...(process.env.DATABASE_SCHEMA_SHARED
              ? { DATABASE_SCHEMA_SHARED: process.env.DATABASE_SCHEMA_SHARED }
              : {}),
            ...(process.env.DATABASE_SCHEMA_MAINNET
              ? { DATABASE_SCHEMA_MAINNET: process.env.DATABASE_SCHEMA_MAINNET }
              : {}),
            ...(process.env.DATABASE_SCHEMA_PREPROD
              ? { DATABASE_SCHEMA_PREPROD: process.env.DATABASE_SCHEMA_PREPROD }
              : {}),
            NETWORK_PREPROD_ENABLED: "false",
            PROBE_KEYS: JSON.stringify(
              fixtures.map(({ prefix, network }) => ({
                prefix,
                network,
                key: `${prefix ?? ""}${suffix}`,
              })),
            ),
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        child.stdout.on("data", (chunk) => {
          output += chunk;
        });
        child.stderr.on("data", (chunk) => {
          output += chunk;
        });
        child.on("close", (code) => resolve({ code, output }));
      });
      expect(absentProbe.code).toBe(0);
      const probeLine = absentProbe.output
        .split("\n")
        .find((line) => line.startsWith("PROBE_RESULT:"));
      const parsedProbe = JSON.parse(
        probeLine?.slice("PROBE_RESULT:".length) ?? "{}",
      ) as {
        hasNetworkEnv: boolean;
        network: string;
        configuredNetwork: string | null;
        results: Array<{
          prefix: string | null;
          network: string;
          status: number;
          reached: boolean;
          body: Record<string, unknown>;
        }>;
      };
      expect(parsedProbe.hasNetworkEnv).toBe(false);
      expect(parsedProbe.network).toBe("Preprod");
      expect(parsedProbe.configuredNetwork).toBeNull();
      expect(parsedProbe.results).toHaveLength(fixtures.length);
      for (const item of parsedProbe.results) {
        if (item.network === "preprod") {
          expect(item.status).toBe(403);
          expect(item.reached).toBe(false);
          expect(item.body).toMatchObject({
            kind: "preprod_off",
            message: "Preprod is switched off",
          });
        } else {
          expect(item.status).toBe(200);
          expect(item.reached).toBe(true);
          expect(item.body).toEqual({
            actor: "user",
            userId: apiKeyUserId,
            organizationId: null,
            role: "admin",
            authenticationMethod: "api_key",
          });
        }
      }

      const response = await listApiKeys(cookie);
      expect(response.status).toBe(200);
      const { apiKeys, total } = await response.json();
      expect(total).toBe(apiKeys.length);
      for (const row of rows) {
        const listed = apiKeys.find((key: { id: string }) => key.id === row.id);
        expect(listed?.prefix).toBe(row.prefix);
        expect(listed?.network).toBe(row.network);
        expect(listed?.start === row.start).toBe(true);
      }
      for (const key of apiKeys) {
        expect(Object.hasOwn(key, "key")).toBe(false);
      }

      const preprodRow = rows.find((row) => row.network === "preprod");
      const deleted = await post(
        "/api-key/delete",
        { keyId: preprodRow?.id },
        { cookie },
      );
      expect(deleted.status).toBe(200);
      expect(
        await prisma.apikey.findUnique({ where: { id: preprodRow?.id } }),
      ).toBeNull();
    });

    it("rejects an unknown API key", async () => {
      const failures = expectCoreLog("error", "Failed to validate API key:");
      const rejected = await requestWithKey(`unknown-${randomUUID()}`);
      expect(rejected.status).toBe(401);
      // Better Auth also catches database errors here. Check the cause of the rejection.
      expect(causeMessage(failures[0]?.cause)).toBe("Invalid API key.");
    });

    it("returns 401 for an invalid, disabled or banned-owner Preprod API key while Preprod is off", async () => {
      expectCoreLog("error", "Failed to validate API key:", 2);
      const preprodLabel = "soko_preprod_";
      const bannedId = randomUUID();
      const createdIds: string[] = [];
      const storePreprod = async (referenceId: string, enabledRow: boolean) => {
        const value = `${preprodLabel}${randomUUID().replaceAll("-", "")}${"d".repeat(32)}`;
        const row = await prisma.apikey.create({
          data: {
            prefix: preprodLabel,
            key: keyHash(value),
            start: value.slice(0, preprodLabel.length + 6),
            referenceId,
            enabled: enabledRow,
            rateLimitEnabled: false,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        });
        createdIds.push(row.id);
        return value;
      };
      try {
        await createApiKeyUser({
          id: bannedId,
          email: `banned-${bannedId}@example.test`,
          name: "Banned Key Owner",
          role: "user",
        });
        await prisma.user.update({
          where: { id: bannedId },
          data: { banned: true },
        });
        const disabledCandidate = await storePreprod(apiKeyUserId, false);
        const bannedCandidate = await storePreprod(bannedId, true);
        for (const candidate of [
          `${preprodLabel}${randomUUID()}`,
          disabledCandidate,
          bannedCandidate,
        ]) {
          expect((await requestWithKey(candidate)).status).toBe(401);
        }
      } finally {
        await prisma.apikey.deleteMany({ where: { id: { in: createdIds } } });
        await prisma.user.deleteMany({ where: { id: bannedId } });
      }
    });

    it(
      "accepts two hours of steady API-key polling and returns 429 for a burst past the rolling limit",
      async () => {
        const minted = await post(
          "/api-key/create",
          { name: "Polling key" },
          { cookie },
        );
        expect(minted.status).toBe(200);
        const { id, key, rateLimitEnabled, rateLimitMax } = await minted.json();
        expect(rateLimitEnabled).toBe(true);
        expect(rateLimitMax).toBe(100);

        const timestamps: number[] = [];
        rateLimitRedis.mockReturnValue({
          status: "ready",
          eval: async (
            _script: string,
            keyCount: number,
            storageKey: string,
            window: number,
            max: number,
          ) => {
            expect(keyCount).toBe(1);
            expect(storageKey.endsWith(`:${id}`)).toBe(true);
            expect(window).toBe(60_000);
            expect(max).toBe(100);
            while (
              timestamps[0] !== undefined &&
              timestamps[0] <= Date.now() - window
            )
              timestamps.shift();
            if (timestamps.length === max)
              return timestamps[0]! + window - Date.now();
            timestamps.push(Date.now());
            return 0;
          },
        });
        const app = new OpenAPIHonoWithAuth();
        app.onError(errorHandler);
        mountCoworkerEvents(app);
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
          for (let poll = 0; poll < 480; poll += 1) {
            expect((await requestWithKey(key)).status).toBe(200);
            vi.advanceTimersByTime(15_000);
          }

          vi.advanceTimersByTime(60_000);
          for (let request = 0; request < 100; request += 1) {
            expect((await requestWithKey(key)).status).toBe(200);
            vi.advanceTimersByTime(100);
          }
          const response = await app.request("/me/events", {
            headers: { authorization: `Bearer ${key}` },
          });
          expect(response.status).toBe(429);
          expect(response.headers.get("Retry-After")).toBe("50");
          expect(await response.json()).toMatchObject({
            retryAfterSeconds: 50,
          });
        } finally {
          vi.useRealTimers();
          rateLimitRedis.mockReset();
        }
      },
      SETUP_TIMEOUT,
    );

    it(
      "gives a Vendor admin only a chat Coworker they own, and a platform admin the rest",
      async () => {
        vi.stubEnv("NETWORK", "Preprod");
        vi.stubEnv("NETWORK_PREPROD_ENABLED", String(onSplitLayout));
        vi.resetModules();
        const { configureSqlTables, sqlTableLayoutFromEnv } = await import(
          "@sokosumi/database/sql-tables"
        );
        const restoreLayout = configureSqlTables(
          sqlTableLayoutFromEnv(process.env),
        );
        const userId = randomUUID();
        const email = `register-${userId}@example.test`;
        const vendor = await prisma.vendor.create({
          data: { name: "Registration Vendor", slug: `register-${userId}` },
        });
        try {
          const { default: coworkers } = await import("@/routes/v1/coworkers");
          const { errorHandler } = await import("@/helpers/error-handler");
          const app = new Hono().route("/v1/coworkers", coworkers);
          app.onError(errorHandler);
          await createApiKeyUser({
            id: userId,
            email,
            name: "Vendor admin",
            role: "user",
            preprodEnabled: true,
          });
          await prisma.vendorMember.create({
            data: { userId, vendorId: vendor.id, role: "admin" },
          });
          const { auth: instance } = await import("./auth");
          const vendorCookie = await signInApiKeyUser(instance, email);
          const adminCookie = await signInApiKeyUser(instance);
          const register = (
            cookie: string,
            name: string,
            network = "mainnet",
            fields: object = {},
          ) =>
            app.request("/v1/coworkers", {
              method: "POST",
              headers: {
                cookie,
                "content-type": "application/json",
                "X-Sokosumi-Network": network,
              },
              body: JSON.stringify({ vendorId: vendor.id, name, ...fields }),
            });

          expect((await register("", "Missing session")).status).toBe(401);
          for (const network of NETWORKS) {
            const name = `Register ${userId} ${network}`;
            const refused = await register(vendorCookie, name, network, {
              capabilities: ["tasks"],
            });
            expect(refused.status).toBe(403);
            expect((await refused.json()).message).toContain("chat only");
            expect(
              await prisma.coworker.count({
                where: { vendorId: vendor.id, name },
              }),
            ).toBe(0);
            const own = await register(vendorCookie, `${name} chat`, network);
            expect(own.status).toBe(201);
            expect((await own.json()).data).toMatchObject({
              capabilities: ["chat"],
              baseURL: null,
              isWhitelisted: false,
              chatRuntimeOwnerUserId: userId,
            });
            const created = await register(adminCookie, name, network, {
              capabilities: ["tasks"],
            });
            expect(created.status).toBe(201);
            const row = await prisma.coworker.findUniqueOrThrow({
              where: { slug: name.toLowerCase().replaceAll(" ", "-") },
            });
            expect(row).toMatchObject({
              name,
              vendorId: vendor.id,
              priority: 0,
              isWhitelisted: false,
            });
            expect((await created.json()).data.id).toBe(row.id);
            expect((await register(adminCookie, name, network)).status).toBe(
              409,
            );
          }
        } finally {
          restoreLayout();
          vi.stubEnv("NETWORK", "Mainnet");
          vi.stubEnv("NETWORK_PREPROD_ENABLED", "false");
          vi.resetModules();
          await prisma.coworker.deleteMany({ where: { vendorId: vendor.id } });
          await prisma.vendor.delete({ where: { id: vendor.id } });
          await prisma.user.deleteMany({ where: { id: userId } });
        }
      },
      SETUP_TIMEOUT,
    );

    it("mints Coworker and Soko Bot keys through their routes and authenticates both", async () => {
      const vendor = await prisma.vendor.create({
        data: { name: "API key fixture", slug: `api-key-${apiKeyUserId}` },
      });
      try {
        const coworker = await prisma.coworker.create({
          data: {
            name: "API key fixture",
            slug: `api-key-${apiKeyUserId}`,
            vendorId: vendor.id,
          },
        });
        const workspace = await prisma.workspace.upsert({
          where: { userId: apiKeyUserId },
          create: { userId: apiKeyUserId },
          update: {},
        });
        const bot = await prisma.sokoBot.create({
          data: { userId: apiKeyUserId, workspaceId: workspace.id },
        });
        const coworkers = new OpenAPIHonoWithAuth();
        mountCoworkerKeyCreate(coworkers);
        const bots = new OpenAPIHonoWithAuth();
        mountSokoBotApiKeyRoutes(bots);
        const app = new Hono()
          .route("/coworkers", coworkers)
          .route("/soko-bots", bots);
        const count = await prisma.apikey.count({
          where: { referenceId: apiKeyUserId },
        });
        for (const [path, prefix, context] of [
          [
            `/coworkers/${coworker.id}/api-keys`,
            "coworker_",
            { actor: "coworker", coworkerId: coworker.id },
          ],
          [
            `/soko-bots/${bot.id}/api-keys`,
            "sokoBot_",
            { actor: "sokoBot", sokoBotId: bot.id },
          ],
        ] as const) {
          const response = await app.request(path, {
            method: "POST",
            headers: { cookie, "content-type": "application/json" },
            body: JSON.stringify({ name: "Agent key", prefix: "custom_" }),
          });
          expect(response.status).toBe(201);
          const {
            data: { id, token },
          } = await response.json();
          expect(token.startsWith(prefix)).toBe(true);
          const row = await prisma.coworkerApiKey.findUniqueOrThrow({
            where: { id },
          });
          expect(row.keyHash === keyHash(token)).toBe(true);
          expect(row.keyStart === token.slice(0, prefix.length + 8)).toBe(true);
          const accepted = await requestWithKey(token);
          expect(accepted.status).toBe(200);
          expect(await accepted.json()).toMatchObject(context);
        }
        expect(
          await prisma.apikey.count({ where: { referenceId: apiKeyUserId } }),
        ).toBe(count);
      } finally {
        await prisma.coworker.deleteMany({ where: { vendorId: vendor.id } });
        await prisma.vendor.delete({ where: { id: vendor.id } });
      }
    });

    it.each(["Mainnet", "Preprod", undefined] as const)(
      "mints, lists and authenticates Mainnet keys with NETWORK=%s",
      async (deployment) => {
        vi.stubEnv("NETWORK", deployment);
        vi.resetModules();
        try {
          const { auth: instance } = await import("./auth");
          const cookie = await signInApiKeyUser(instance);
          for (const body of [
            { name: "Default" },
            { name: "Explicit", network: "mainnet" },
          ]) {
            const userFind = vi.spyOn(prisma.user, "findUnique");
            const response = await post(
              "/api-key/create",
              body,
              { cookie },
              instance,
            );
            expect(response.status).toBe(200);
            expect(userFind.mock.calls.length).toBe(0);
            userFind.mockRestore();
            const { id, key, prefix } = await response.json();
            expect(prefix).toBe("soko_mainnet_");
            expect(/^soko_mainnet_[a-zA-Z]{64}$/.test(key)).toBe(true);
            const row = await prisma.apikey.findUniqueOrThrow({
              where: { id },
            });
            expect(row.referenceId).toBe(apiKeyUserId);
            expect(row.prefix).toBe(prefix);
            expect(row.start === key.slice(0, 19)).toBe(true);
            expect(row.key === keyHash(key)).toBe(true);
            const list = await listApiKeys(cookie, instance);
            expect(list.status).toBe(200);
            const listed = (await list.json()).apiKeys.find(
              (entry: { id: string }) => entry.id === id,
            );
            expect(listed?.network).toBe("mainnet");
            expect(listed?.prefix).toBe(prefix);
            expect(listed?.start === row.start).toBe(true);
            const accepted = await requestWithKey(key);
            expect(accepted.status).toBe(200);
            expect(await accepted.json()).toMatchObject({
              actor: "user",
              userId: apiKeyUserId,
              authenticationMethod: "api_key",
            });
          }
          await expectCreateRefused(
            apiKeyUserId,
            cookie,
            { name: "Rejected key", network: "preprod" },
            403,
            { kind: "preprod_off" },
            instance,
          );
        } finally {
          vi.stubEnv("NETWORK", "Mainnet");
          vi.resetModules();
        }
      },
      SETUP_TIMEOUT,
    );

    describe.runIf(onSplitLayout)("with Preprod switched on", () => {
      let enabledAuth: typeof auth;
      let optedInOrganizationId: string;
      let otherOrganizationId: string;
      const organizationSlug = (preprodEnabled: boolean) =>
        `api-key-access-${preprodEnabled}-${apiKeyUserId}`;
      const people = [
        { name: "plain user", role: "user" },
        {
          name: "member of a non-opted-in organization",
          role: "user",
          organization: false,
        },
        { name: "platform admin", role: "admin", allowed: true },
        { name: "opted-in user", role: "user", optedIn: true, allowed: true },
        {
          name: "member of an opted-in organization",
          role: "user",
          organization: true,
          allowed: true,
        },
      ];
      const userIds: string[] = [];

      beforeAll(async () => {
        vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
        vi.resetModules();
        try {
          ({ auth: enabledAuth } = await import("./auth"));
        } finally {
          vi.stubEnv("NETWORK_PREPROD_ENABLED", "false");
        }
        const [optedIn, other] = await Promise.all(
          [true, false].map((preprodEnabled) =>
            prisma.organization.create({
              data: {
                name: "API key access fixture",
                slug: organizationSlug(preprodEnabled),
                preprodEnabled,
              },
            }),
          ),
        );
        optedInOrganizationId = optedIn.id;
        otherOrganizationId = other.id;
      }, SETUP_TIMEOUT);

      afterAll(async () => {
        await prisma.apikey.deleteMany({
          where: { referenceId: { in: userIds } },
        });
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        await prisma.organization.deleteMany({
          where: {
            slug: {
              in: [organizationSlug(true), organizationSlug(false)],
            },
          },
        });
        vi.resetModules();
      });

      it("requires a session to mint a Preprod key", async () => {
        const count = await prisma.apikey.count();
        const response = await post(
          "/api-key/create",
          { network: "preprod" },
          {},
          enabledAuth,
        );
        expect(response.status).toBe(401);
        expect(await prisma.apikey.count()).toBe(count);
      });

      it.each(people)(
        "enforces Preprod access for $name",
        async ({ name, role, organization, optedIn, allowed }) => {
          const id = randomUUID();
          const email = `api-key-${id}@example.test`;
          userIds.push(id);
          await createApiKeyUser({
            id,
            email,
            name,
            role,
            preprodEnabled: optedIn,
          });
          if (organization !== undefined) {
            await prisma.member.create({
              data: {
                userId: id,
                organizationId: otherOrganizationId,
                createdAt: new Date(0),
              },
            });
          }
          if (organization) {
            await prisma.member.create({
              data: { userId: id, organizationId: optedInOrganizationId },
            });
          }
          const cookie = await signInApiKeyUser(enabledAuth, email);
          if (organization) {
            const session = await prisma.session.findFirstOrThrow({
              where: { userId: id },
              select: { activeOrganizationId: true },
            });
            expect(session.activeOrganizationId).toBe(otherOrganizationId);
          }
          const body = { name: "Preprod key", network: "preprod" };
          if (!allowed) {
            await expectCreateRefused(
              id,
              cookie,
              body,
              403,
              { kind: "preprod_access_required" },
              enabledAuth,
            );
            return;
          }

          const response = await post(
            "/api-key/create",
            body,
            { cookie },
            enabledAuth,
          );
          expect(response.status).toBe(200);
          const {
            id: keyId,
            key,
            name: keyName,
            prefix,
          } = await response.json();
          expect(keyName).toBe(body.name);
          expect(/^soko_preprod_[a-zA-Z]{64}$/.test(key)).toBe(true);
          expect(prefix).toBe("soko_preprod_");
          const row = await prisma.apikey.findUniqueOrThrow({
            where: { id: keyId },
          });
          expect(row.referenceId).toBe(id);
          expect(row.prefix).toBe(prefix);
          expect(row.start === key.slice(0, 19)).toBe(true);
          expect(row.key === keyHash(key)).toBe(true);

          const listed = await listApiKeys(cookie, enabledAuth);
          expect(listed.status).toBe(200);
          const { apiKeys } = await listed.json();
          expect(apiKeys.length).toBe(1);
          expect(apiKeys[0].id).toBe(keyId);
          expect(apiKeys[0].network).toBe("preprod");
          expect(apiKeys[0].prefix).toBe(prefix);
          expect(apiKeys[0].start === row.start).toBe(true);
        },
      );

      it.each(["Mainnet", "Preprod", undefined] as const)(
        "uses the requested Network with routing on and NETWORK=%s",
        async (deployment) => {
          vi.stubEnv("NETWORK", deployment);
          vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
          vi.resetModules();
          try {
            const { auth: instance } = await import("./auth");
            const { authMiddleware: verify } = await import(
              "@/middleware/auth"
            );
            const cookie = await signInApiKeyUser(instance);
            const userFind = vi.spyOn(prisma.user, "findUnique");
            for (const network of [undefined, ...NETWORKS]) {
              userFind.mockClear();
              const response = await post(
                "/api-key/create",
                { name: "Requested Network", network },
                { cookie },
                instance,
              );
              expect(response.status).toBe(200);
              expect(userFind.mock.calls.length).toBe(
                network === "preprod" ? 1 : 0,
              );
              const { id, key, prefix } = await response.json();
              const expected = network ?? "mainnet";
              expect(prefix).toBe(USER_API_KEY_PREFIXES[expected]);
              const row = await prisma.apikey.findUniqueOrThrow({
                where: { id },
              });
              expect(row.prefix).toBe(prefix);
              expect(row.start === key.slice(0, 19)).toBe(true);
              const verified = await requestWithKey(key, verify);
              expect(verified.status).toBe(200);
              expect((await verified.json()).apiKeyNetwork).toBe(expected);
            }
          } finally {
            vi.stubEnv("NETWORK", "Mainnet");
            vi.stubEnv("NETWORK_PREPROD_ENABLED", "false");
            vi.resetModules();
          }
        },
      );
    });
  });
});
