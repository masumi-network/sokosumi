import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import prisma from "@/lib/db/prisma";
import { searchOwnMeetings } from "./read-meetings";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const userId = randomUUID();
const workspaceId = randomUUID();
const NOW = new Date("2026-12-05T12:00:00.000Z");

describe.skipIf(!enabled)("Calendar event search", () => {
  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Event search",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        workspace: { create: { id: workspaceId } },
      },
    });
    await prisma.calendarEvent.createMany({
      data: ["50%_off review", "50x off review", "Board review"].map(
        (title, index) => ({
          workspaceId,
          userId,
          title,
          startsAt: new Date(NOW.getTime() + (index + 1) * 3_600_000),
          endsAt: new Date(NOW.getTime() + (index + 2) * 3_600_000),
        }),
      ),
    });
  });
  afterAll(async () => {
    await prisma.calendarEvent.deleteMany({ where: { workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("treats % and _ in the search as literal text", async () => {
    const found = await searchOwnMeetings(workspaceId, userId, "50%_", 5, NOW);
    expect(found.map((event) => event.title)).toEqual(["50%_off review"]);
  });

  it("matches titles case-insensitively", async () => {
    const found = await searchOwnMeetings(
      workspaceId,
      userId,
      "REVIEW",
      5,
      NOW,
    );
    expect(found).toHaveLength(3);
  });
});
