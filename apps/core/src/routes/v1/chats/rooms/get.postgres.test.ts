import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import { MemberRole } from "@sokosumi/database";
import { describe, expect, it } from "vitest";
import prisma from "@/lib/db/prisma";
import { createCoreApp } from "@/lib/server-app";
import { coreLogEvents } from "@/test/core-log";
import { recorded } from "@/test/recorded-sql";
import {
  createPasswordUser,
  createCoreApp as createSessionApp,
  ORIGIN,
  signIn,
} from "@/test-fixtures/core-session";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

describe.skipIf(!enabled)("GET /v1/chats/rooms with a session", () => {
  it("bounds the SQL on a cookie-cache miss in the active organization", async () => {
    const sessionApp = createSessionApp();
    const app = createCoreApp().route("/", sessionApp);
    const user = await createPasswordUser("Rooms query count");
    const orgId = randomUUID();
    try {
      await prisma.organization.create({
        data: {
          id: orgId,
          name: "Rooms query count",
          slug: orgId,
          members: { create: { userId: user.id, role: MemberRole.OWNER } },
        },
      });
      const cookie = await signIn(sessionApp, user.email);
      const { statements, error } = await recorded(async () => {
        const response = await app.request(`${ORIGIN}/v1/chats/rooms`, {
          headers: { cookie, origin: ORIGIN },
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          data: [],
          meta: { pagination: { total: 0 } },
        });
      });

      expect(error).toBeUndefined();
      expect(coreLogEvents()).toContainEqual(
        expect.objectContaining({
          userId: user.id,
          user: { id: user.id, email: `${user.email[0]}***@example.test` },
          organization: { id: orgId },
          auth: expect.objectContaining({ identified: true }),
        }),
      );
      expect(statements).toHaveLength(14);
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
      await prisma.organization.deleteMany({ where: { id: orgId } });
      await prisma.$disconnect();
    }
  });
});
