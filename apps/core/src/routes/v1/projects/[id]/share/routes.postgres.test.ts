import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import { getPublicSharedResourceByToken } from "@/helpers/public-share";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountProjectShareRoutes from "./routes";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const userId = randomUUID();
const workspaceId = randomUUID();

function request(projectId: string, method: "PUT" | "DELETE") {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId,
      organizationId: null,
      role: "user",
      authenticationMethod: "session",
    });
    c.set("workspaceContext", { workspaceId, userId, organizationId: null });
    await next();
  });
  app.onError(errorHandler);
  mountProjectShareRoutes(app);
  return app.request(`http://localhost/${projectId}/share`, { method });
}

// Real PostgreSQL: the unique projectId and the single-target check.
describe.skipIf(!enabled)("Project client progress link", () => {
  let projectId: string;

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Project share fixture",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        workspace: { create: { id: workspaceId } },
      },
    });
    projectId = (
      await prisma.project.create({ data: { workspaceId, name: "Shared" } })
    ).id;
  });

  afterAll(async () => {
    await prisma.publicShare.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("gives parallel first creates the same link", async () => {
    // Hold every Project share insert for 250 ms, so the four first creates
    // overlap for certain and all but one meet the unique projectId. Cleanup
    // also runs when setup fails part way.
    const table = sharedTable("jobShare").text;
    let responses: Response[];
    try {
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION sokd518_slow_project_share() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW."projectId" IS NOT NULL THEN PERFORM pg_sleep(0.25); END IF;
          RETURN NEW;
        END $$`);
      await prisma.$executeRawUnsafe(
        `CREATE TRIGGER sokd518_slow_project_share BEFORE INSERT ON ${table}
         FOR EACH ROW EXECUTE FUNCTION sokd518_slow_project_share()`,
      );
      responses = await Promise.all(
        Array.from({ length: 4 }, () => request(projectId, "PUT")),
      );
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS sokd518_slow_project_share ON ${table}`,
      );
      await prisma.$executeRawUnsafe(
        "DROP FUNCTION IF EXISTS sokd518_slow_project_share()",
      );
    }

    expect(responses.map((response) => response.status)).toEqual([
      200, 200, 200, 200,
    ]);
    const tokens = await Promise.all(
      responses.map(async (response) => (await response.json()).data.token),
    );
    expect(new Set(tokens).size).toBe(1);
  });

  it("keeps the token on a later create", async () => {
    const first = (await (await request(projectId, "PUT")).json()).data.token;
    const again = (await (await request(projectId, "PUT")).json()).data.token;
    expect(again).toBe(first);
  });

  it("stops the link so its token no longer resolves", async () => {
    const created = await request(projectId, "PUT");
    const { token } = (await created.json()).data;
    expect(await getPublicSharedResourceByToken(token)).toMatchObject({
      kind: "project",
    });

    expect((await request(projectId, "DELETE")).status).toBe(200);
    expect(await getPublicSharedResourceByToken(token)).toBeNull();
  });
});
