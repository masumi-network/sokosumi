import { randomUUID } from "node:crypto";
import { AUTH_CAPTCHA_ACTION, AUTH_CAPTCHA_HEADER } from "@sokosumi/utils";
import { hashPassword } from "better-auth/crypto";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { deletePersonalWorkspace } from "@/helpers/personal-workspace";
import { auth } from "@/lib/auth";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireWorkspaceContext } from "@/middleware/workspace";

vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
}));

vi.mock("@/lib/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/redis")>()),
  getRedisRateLimitClient: vi.fn(),
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const origin = "https://example.com";
const password = "fixture-password-long";

const app = new OpenAPIHonoWithAuth({ includeWorkspaceContext: true });
app.get("/", (c) => c.json(requireWorkspaceContext(c.var.workspaceContext)));

let userId: string;
let oldestOrganizationId: string;
let otherOrganizationId: string;

async function signIn(): Promise<string> {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({ success: true, action: AUTH_CAPTCHA_ACTION }),
  );
  const response = await auth.handler(
    new Request(`${origin}/auth/sign-in/email`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        [AUTH_CAPTCHA_HEADER]: "fixture-turnstile-token",
      },
      body: JSON.stringify({ email: `${userId}@example.test`, password }),
    }),
  );
  expect(response.status).toBe(200);
  return cookieHeader(response);
}

/** What the browser sends next. Includes the cached session. */
function cookieHeader(response: Response): string {
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  expect(cookie).toContain("session_data=");
  return cookie;
}

function readSession(cookie: string): Promise<Response> {
  return auth.handler(
    new Request(`${origin}/auth/get-session`, { headers: { cookie } }),
  );
}

async function activeOrganizationId(response: Response) {
  const { session } = (await response.json()) as {
    session: { activeOrganizationId: string | null };
  };
  return session.activeOrganizationId;
}

function storedSession() {
  return prisma.session.findFirstOrThrow({ where: { userId } });
}

describe.runIf(enabled)("a session's workspace with PostgreSQL", () => {
  beforeEach(async () => {
    userId = randomUUID();
    await prisma.user.create({
      data: {
        id: userId,
        name: "Session Workspace Fixture",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        workspace: { create: {} },
        accounts: {
          create: {
            accountId: userId,
            providerId: "credential",
            password: await hashPassword(password),
          },
        },
      },
    });
    const organizationIds: string[] = [];
    for (const year of [2024, 2025]) {
      const { id } = await prisma.organization.create({
        data: {
          name: "Session Workspace Fixture",
          slug: randomUUID(),
          createdAt: new Date(),
          workspace: { create: {} },
          members: {
            create: {
              userId,
              role: "member",
              createdAt: new Date(Date.UTC(year, 0, 1)),
            },
          },
        },
      });
      organizationIds.push(id);
    }
    [oldestOrganizationId, otherOrganizationId] = organizationIds as [
      string,
      string,
    ];
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.organization.deleteMany({
      where: { id: { in: [oldestOrganizationId, otherOrganizationId] } },
    });
  });

  afterAll(() => prisma.$disconnect());

  it("keeps a personal session personal", async () => {
    const cookie = await signIn();

    expect(await activeOrganizationId(await readSession(cookie))).toBeNull();
    const response = await app.request("/", { headers: { cookie } });
    expect(await response.json()).toMatchObject({
      userId,
      organizationId: null,
    });
  });

  it("moves a session off a deleted personal workspace", async () => {
    const cookie = await signIn();
    await deletePersonalWorkspace(userId);
    const { preferredOrganizationId } = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });

    const request = await app.request("/", { headers: { cookie } });
    expect(request.status).toBe(200);
    expect(await request.json()).toMatchObject({
      organizationId: preferredOrganizationId,
    });
    expect((await storedSession()).activeOrganizationId).toBe(
      preferredOrganizationId,
    );

    // The browser still sends the cookie cached before the delete.
    const session = await readSession(cookie);
    const refreshed = cookieHeader(session);
    expect(await activeOrganizationId(session)).toBe(preferredOrganizationId);
    expect(refreshed).not.toBe(cookie);
  });

  it("follows a newer switch instead of overwriting it", async () => {
    const cookie = await signIn();
    await deletePersonalWorkspace(userId);
    await prisma.user.update({
      where: { id: userId },
      data: { preferredOrganizationId: oldestOrganizationId },
    });
    await prisma.session.updateMany({
      where: { userId },
      data: { activeOrganizationId: otherOrganizationId },
    });

    expect(await activeOrganizationId(await readSession(cookie))).toBe(
      otherOrganizationId,
    );
    expect((await storedSession()).activeOrganizationId).toBe(
      otherOrganizationId,
    );
  });

  it("moves a removed member without a personal workspace to another organization", async () => {
    await deletePersonalWorkspace(userId);
    await prisma.user.update({
      where: { id: userId },
      data: { preferredOrganizationId: oldestOrganizationId },
    });
    const cookie = await signIn();
    await prisma.member.deleteMany({
      where: { userId, organizationId: oldestOrganizationId },
    });

    const response = await app.request("/", { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      organizationId: otherOrganizationId,
    });
    expect((await storedSession()).activeOrganizationId).toBe(
      otherOrganizationId,
    );
  });

  it("leaves a person with no workspace without one", async () => {
    const cookie = await signIn();
    await prisma.member.deleteMany({ where: { userId } });
    await prisma.workspace.delete({ where: { userId } });

    expect(await activeOrganizationId(await readSession(cookie))).toBeNull();
    expect((await app.request("/", { headers: { cookie } })).status).toBe(403);
  });
});
