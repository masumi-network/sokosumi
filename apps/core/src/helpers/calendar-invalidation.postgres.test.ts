import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { publishCalendarInvalidationToUsers } from "@/lib/ably/publish";
import prisma from "@/lib/db/prisma";

import { announceMeetingsChanged } from "./calendar-invalidation";

vi.mock("@/lib/ably/publish", () => ({
  publishCalendarAccessRevoked: vi.fn(),
  publishCalendarInvalidationToUsers: vi.fn(),
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

describe.runIf(enabled)("announceMeetingsChanged", () => {
  const suffix = randomUUID();
  let userId = "";
  let organizationId = "";
  let workspaceId = "";

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: {
        name: "Meetings",
        email: `meetings-${suffix}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    userId = user.id;
    const organization = await prisma.organization.create({
      data: { name: "Meetings", slug: suffix },
    });
    organizationId = organization.id;
    workspaceId = (await prisma.workspace.create({ data: { organizationId } }))
      .id;
    await prisma.member.create({
      data: { userId, organizationId, role: "owner" },
    });
  });

  afterAll(async () => {
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("queues one Calendar invalidation through the shared function and delivers it to the members", async () => {
    await announceMeetingsChanged(workspaceId);
    const rows = await prisma.calendarInvalidationOutbox.findMany({
      where: { workspaceId },
      select: { payload: true, publishedAt: true },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toMatchObject({ kind: "meetings_changed" });
    expect(rows[0]?.publishedAt).not.toBeNull();
    expect(publishCalendarInvalidationToUsers).toHaveBeenCalledWith(
      expect.objectContaining({
        userIds: [userId],
        workspaceId,
        invalidation: expect.objectContaining({
          payload: expect.objectContaining({ kind: "meetings_changed" }),
        }),
      }),
    );
  });
});
