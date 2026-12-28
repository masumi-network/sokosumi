import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { afterAll, describe, expect, it, vi } from "vitest";

import prisma from "@/lib/db/prisma";
import { chunkExtractedText } from "@/lib/files/extraction";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountTaskSummary from "@/routes/v1/tasks/summary/get";
import { calendarInvalidationOutboxService } from "@/services/calendar-invalidation-outbox.service";
import {
  claimConnections,
  dropOwnEvent,
  ensureSyncRows,
  putOwnEvent,
  readStoredEvents,
} from "@/services/connected-calendar-store";
import { breakDownContacts } from "@/services/contact-breakdown.service";
import {
  enrichCompanies,
  listCompanies,
} from "@/services/contact-companies.service";
import { refreshContactFamiliarity } from "@/services/contact-scores.service";
import { settleExpiredPullMention } from "@/services/coworker-chat-runtime.service";
import { moveDriveFolder } from "@/services/drive-folder.service";
import { runDriveFolderBackfill } from "@/services/drive-folder-backfill.service";
import { writeVersionChunks } from "@/services/file-index.service";
import { stampCalendarRead } from "@/services/soko-bot-integrations.service";
import { withFixtureSchemas } from "@/test/split-layout";

const session = vi.hoisted(() => ({
  tx: undefined as Prisma.TransactionClient | undefined,
}));
vi.mock("@/lib/db/prisma", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/prisma")>();
  return {
    ...actual,
    default: new Proxy(actual.default, {
      get(target, key) {
        // Run interactive transactions on the same connection as SET LOCAL.
        const tx = session.tx;
        if (tx && key === "$transaction")
          return (run: (client: Prisma.TransactionClient) => unknown) =>
            run(tx);
        const client = tx ?? target;
        return Reflect.get(client, key, client);
      },
    }),
  };
});
vi.mock("@/lib/drive-blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/drive-blob")>()),
  driveList: async () => ({ blobs: [], hasMore: false }),
}));
vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtimeById: async () => undefined,
  publishChatRoomMessageRealtime: async () => undefined,
}));
vi.mock("@/helpers/chat-room-message-created-effects", () => ({
  invalidateChatRoomMessageReaders: async () => undefined,
}));
vi.mock("@/middleware/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/middleware/auth")>()),
  authMiddleware: (await import("@/test-fixtures/auth-middleware"))
    .stubAuthMiddleware,
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

afterAll(() => prisma.$disconnect());

describe.runIf(enabled).each(["UTC", "Europe/Berlin", "America/New_York"])(
  "SQL dates in %s",
  (zone) => {
    async function inSession(
      run: (tx: Prisma.TransactionClient, now: Date) => Promise<void>,
    ) {
      const rollback = Symbol("rollback fixtures");
      await withFixtureSchemas(async (tx) => {
        // set_config(..., true) is SET LOCAL with a bind parameter.
        await tx.$queryRaw`SELECT set_config('TimeZone', ${zone}, true)`;
        const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`
          SELECT now() AT TIME ZONE 'UTC' AS now
        `;
        session.tx = tx;
        try {
          await run(tx, now);
        } finally {
          session.tx = undefined;
        }
        throw rollback;
      }).catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    }

    async function owner(tx: Prisma.TransactionClient, now: Date) {
      const userId = randomUUID();
      await tx.user.create({
        data: {
          id: userId,
          name: "SQL dates owner",
          email: `${userId}@example.test`,
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
      });
      const { id: workspaceId } = await tx.workspace.create({
        data: { userId },
      });
      return { workspaceId, userId, sokoBotId: null };
    }

    it("dates a Mailbox note and a saved draft in UTC", async () => {
      await inSession(async (tx, now) => {
        const { workspaceId, userId } = await owner(tx, now);
        const { id: mailboxId } = await tx.mailbox.create({
          data: {
            workspaceId,
            address: `${randomUUID()}@cmo.test`,
            displayName: "Sales",
            resendInboxId: randomUUID(),
            state: "ACTIVE",
          },
        });
        const { createdAt } = await tx.mailboxThreadNote.create({
          data: {
            id: randomUUID(),
            mailboxId,
            resendThreadId: "one",
            authorUserId: userId,
            text: "Hi",
          },
        });
        const draft = await tx.mailboxSavedDraft.create({
          data: { id: randomUUID(), mailboxId, revision: 1 },
        });
        // The column rounds to the millisecond, the read of `now` cuts it off.
        for (const at of [createdAt, draft.createdAt, draft.updatedAt])
          expect(Math.abs(+at - +now)).toBeLessThanOrEqual(1);
      });
    });

    it("keeps an open task's worked time in the UTC reporting window", async () => {
      await inSession(async (tx, now) => {
        const { workspaceId, userId } = await owner(tx, now);
        const { id: taskId } = await tx.task.create({
          data: {
            name: "Open task",
            status: "RUNNING",
            workspaceId,
            ownerId: userId,
          },
        });
        await tx.taskEvent.create({
          data: {
            taskId,
            status: "RUNNING",
            createdAt: new Date(+now - 60 * MINUTE_MS),
          },
        });

        const app = new OpenAPIHonoWithAuth();
        app.use("*", async (c, next) => {
          c.set("requestId", randomUUID());
          c.set("isAuthenticated", true);
          c.set("authContext", {
            actor: "user",
            userId,
            organizationId: null,
            role: "user",
          });
          c.set("workspaceContext", {
            workspaceId,
            userId,
            organizationId: null,
          });
          await next();
        });
        mountTaskSummary(app);
        await tx.$executeRaw`SET LOCAL search_path TO DEFAULT`;
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
          // With either cutoff, the task contributes its full hour on the database clock.
          for (const requestAt of [+now, +now + DAY_MS - 60 * MINUTE_MS]) {
            vi.setSystemTime(requestAt);
            const response = await app.request("/summary");
            expect(response.status).toBe(200);
            expect(await response.json()).toMatchObject({
              data: { workedMinutes: 60 },
            });
          }
        } finally {
          vi.useRealTimers();
        }
      });
    });

    it("prunes only published Calendar rows past the UTC retention cutoff", async () => {
      await inSession(async (tx, now) => {
        const workspaceId = randomUUID();
        const cutoff = +now - 7 * DAY_MS;
        await tx.calendarInvalidationOutbox.createMany({
          data: [30, -30, null].map((offset) => ({
            workspaceId,
            dedupeKey: randomUUID(),
            calendarRevision: 1,
            payload: {},
            publishedAt:
              offset === null ? null : new Date(cutoff + offset * MINUTE_MS),
          })),
        });
        await tx.$executeRaw`SET LOCAL search_path TO DEFAULT`;
        await calendarInvalidationOutboxService.syncInvalidations({
          shouldContinue: () => false,
        });
        const rows = await tx.calendarInvalidationOutbox.findMany({
          where: { workspaceId },
          select: { publishedAt: true },
        });
        expect(rows).toHaveLength(2);
        expect(rows).toEqual(
          expect.arrayContaining([
            { publishedAt: null },
            { publishedAt: new Date(cutoff + 30 * MINUTE_MS) },
          ]),
        );
      });
    });

    it("categorizes contacts on either side of the UTC recency boundary", async () => {
      await inSession(async (tx, now) => {
        const actor = await owner(tx, now);
        await tx.contact.createMany({
          data: [30, 90, 365].flatMap((days) =>
            [30, -30].map((offset) => ({
              workspaceId: actor.workspaceId,
              name: `Contact ${days} days ${offset} minutes`,
              lastContactAt: new Date(
                +now - days * DAY_MS + offset * MINUTE_MS,
              ),
            })),
          ),
        });
        await tx.$executeRaw`SET LOCAL search_path TO DEFAULT`;
        const { groups } = await breakDownContacts(actor, {
          filter: {},
          by: "lastContact",
        });
        expect(groups).toMatchObject([
          { key: "30d", count: 1 },
          { key: "90d", count: 2 },
          { key: "365d", count: 2 },
          { key: "older", count: 1 },
        ]);
      });
    });

    it("stamps refreshed and reset contact scores in UTC", async () => {
      await inSession(async (tx, now) => {
        const { workspaceId, userId } = await owner(tx, now);
        const reset = await tx.contact.create({
          data: { workspaceId, name: "Reset" },
        });
        const scored = await tx.contact.create({
          data: { workspaceId, name: "Scored" },
        });
        const firstScore = await tx.contact.create({
          data: { workspaceId, name: "First score" },
        });
        await tx.contactScore.createMany({
          data: [
            { workspaceId, userId, contactId: reset.id, familiarity: 80 },
            { workspaceId, userId, contactId: scored.id, familiarity: 0 },
          ],
        });
        await tx.contactInteraction.create({
          data: {
            workspaceId,
            userId,
            contactId: scored.id,
            occurredAt: now,
            channel: "EMAIL",
            summary: "Met",
          },
        });
        // At 180 days, the score is just below 30.5. A four-hour age shift rounds to 31.
        await tx.contactInteraction.createMany({
          data: Array.from({ length: 10 }, (_, index) => ({
            workspaceId,
            userId,
            contactId: firstScore.id,
            occurredAt: new Date(+now - 180 * DAY_MS),
            channel: index === 0 ? "MEETING" : "EMAIL",
            direction: index < 2 ? "IN" : "OUT",
            summary: "Previously met",
          })),
        });
        await tx.$executeRaw`SET LOCAL search_path TO DEFAULT`;
        await refreshContactFamiliarity(tx, { workspaceId });
        const scores = await tx.contactScore.findMany({
          where: { workspaceId },
        });
        expect(scores).toHaveLength(3);
        expect(scores.find((row) => row.contactId === reset.id)).toMatchObject({
          familiarity: 0,
        });
        expect(
          scores.find((row) => row.contactId === scored.id)?.familiarity,
        ).toBeGreaterThan(0);
        expect(
          scores.find((row) => row.contactId === firstScore.id)?.familiarity,
        ).toBe(30);
        for (const score of scores) {
          expect.soft(Math.abs(+score.updatedAt - +now)).toBeLessThanOrEqual(1);
        }
      });
    });

    it("stamps inactive companies and completed lookups in UTC", async () => {
      await inSession(async (tx, now) => {
        const actor = await owner(tx, now);
        const { workspaceId } = actor;
        const orphan = await tx.contactCompany.create({
          data: { workspaceId, key: "n:orphan", name: "Orphan" },
        });
        await tx.contact.create({
          data: {
            workspaceId,
            name: "Person",
            organization: "Active",
            channels: {
              create: {
                workspaceId,
                type: "EMAIL",
                value: "person@active.example",
              },
            },
          },
        });
        await tx.$executeRaw`SET LOCAL search_path TO DEFAULT`;
        await listCompanies(actor, { limit: 10 });
        const result = await enrichCompanies(workspaceId, {
          limit: 1,
          usd: 1,
          deps: {
            fetchPage: async () => "<p>Active Company</p>",
            generate: async () => ({
              text: '{"description":"Active company"}',
              costUsd: 0,
            }),
          },
        });
        expect(result.filled).toBe(1);
        const inactive = await tx.contactCompany.findUniqueOrThrow({
          where: { id: orphan.id },
        });
        const enriched = await tx.contactCompany.findFirstOrThrow({
          where: { workspaceId, enrichedAt: { not: null } },
        });
        for (const stamp of [
          inactive.inactiveSince,
          enriched.enrichedAt,
          enriched.updatedAt,
        ]) {
          expect(stamp).toBeInstanceOf(Date);
          expect.soft(Math.abs(Number(stamp) - +now)).toBeLessThanOrEqual(1);
        }
      });
    });

    it("stamps a moved Drive folder in UTC", async () => {
      await inSession(async (tx, now) => {
        const { workspaceId, userId: ownerId } = await owner(tx, now);
        const store = { workspaceId, ownerId, sourceScope: "USER" } as const;
        const createdAt = new Date(+now - DAY_MS);
        // Reconciliation creates the destination before the metadata update.
        await tx.driveFolder.createMany({
          data: [
            { ...store, path: "old", createdAt, createdByUserId: ownerId },
            { ...store, path: "new", updatedAt: createdAt },
          ],
        });
        await tx.$executeRaw`SET LOCAL search_path TO DEFAULT`;
        await moveDriveFolder({
          workspaceId,
          ownerId,
          scope: "user",
          fromFolderPath: "old",
          toFolderPath: "new",
        });
        const folder = await tx.driveFolder.findFirstOrThrow({
          where: { ...store, path: "new" },
        });
        expect(folder.createdByUserId).toBe(ownerId);
        expect(folder.createdAt).toEqual(createdAt);
        expect(Math.abs(+folder.updatedAt - +now)).toBeLessThanOrEqual(1);
      });
    });

    it("stamps backfilled Drive folders in UTC", async () => {
      await inSession(async (tx, now) => {
        const { workspaceId, userId } = await owner(tx, now);
        const createdAt = new Date(+now - DAY_MS);
        await tx.fileResource.create({
          data: {
            workspaceId,
            sourceKind: "DRIVE_UPLOAD",
            sourceScope: "USER",
            sourceId: `drive/users/${userId}/Backfilled/a.txt`,
            displayName: "a.txt",
            normalizedName: "a.txt",
            createdAt,
          },
        });
        await tx.$executeRaw`SET LOCAL search_path TO DEFAULT`;
        await runDriveFolderBackfill({
          dryRun: false,
          rowsPerBatch: 50,
          blobStores: null,
        });
        const folder = await tx.driveFolder.findFirstOrThrow({
          where: { ownerId: userId, path: "Backfilled" },
        });
        expect(folder.createdAt).toEqual(createdAt);
        expect(Math.abs(+folder.updatedAt - +now)).toBeLessThanOrEqual(1);
      });
    });

    it("stamps new file chunks in UTC", async () => {
      await inSession(async (tx, now) => {
        const { workspaceId, userId } = await owner(tx, now);
        const source = {
          workspaceId,
          sourceKind: "DRIVE_UPLOAD",
          sourceScope: "USER",
        } as const;
        const scope = await tx.fileEvidenceScope.create({
          data: { ...source, sourceId: userId, actorKinds: ["interactive"] },
        });
        const resource = await tx.fileResource.create({
          data: {
            ...source,
            sourceId: `${userId}/notes`,
            displayName: "Notes",
            normalizedName: "notes",
          },
        });
        const version = await tx.fileVersion.create({
          data: { resourceId: resource.id, revision: 1, objectKey: "notes" },
        });
        await tx.$executeRaw`SET LOCAL search_path TO DEFAULT`;
        await writeVersionChunks({
          versionId: version.id,
          evidenceScopeId: scope.id,
          scopeVersion: 1,
          chunks: chunkExtractedText("Notes for the reader"),
          client: tx,
        });
        const chunk = await tx.fileChunk.findFirstOrThrow({
          where: { versionId: version.id },
        });
        expect(Math.abs(+chunk.createdAt - +now)).toBeLessThanOrEqual(1);
      });
    });

    it("expires a pull Coworker's queued turn on the UTC clock", async () => {
      await inSession(async (tx, now) => {
        const { userId } = await owner(tx, now);
        const vendor = await tx.vendor.create({
          data: { name: "Vendor", slug: `vendor-${randomUUID()}` },
        });
        const coworker = await tx.coworker.create({
          data: {
            name: "Codex",
            slug: `codex-${randomUUID()}`,
            vendorId: vendor.id,
            capabilities: ["chat"],
          },
        });
        const room = await tx.chatRoom.create({
          data: {
            name: "pilot",
            slug: `pilot-${randomUUID()}`,
            kind: "channel",
            createdByUserId: userId,
          },
        });
        // Half an hour either side: a session-local clock is off by hours.
        const queued = async (offsetMs: number) => {
          const message = await tx.chatRoomMessage.create({
            data: { roomId: room.id, senderUserId: userId, content: "hi" },
          });
          const { id } = await tx.chatRoomMention.create({
            data: {
              messageId: message.id,
              coworkerId: coworker.id,
              status: "pending",
              runtimeQueuedUntil: new Date(+now + offsetMs),
            },
          });
          return id;
        };
        expect(
          await settleExpiredPullMention(await queued(30 * MINUTE_MS)),
        ).toBe("live");
        const expired = await queued(-30 * MINUTE_MS);
        expect(await settleExpiredPullMention(expired)).toBe("settled");
        const row = await tx.chatRoomMention.findUniqueOrThrow({
          where: { id: expired },
        });
        expect(Math.abs(+row.updatedAt - +now)).toBeLessThanOrEqual(1_000);
      });
    });

    it("stamps a calendar read in UTC", async () => {
      await inSession(async (tx, now) => {
        const { workspaceId } = await owner(tx, now);
        const bot = await tx.sokoBot.create({ data: { workspaceId } });
        const { id } = await tx.sokoBotIntegration.create({
          data: {
            sokoBotId: bot.id,
            provider: "googlecalendar",
            status: "ACTIVE",
            composioAccountId: randomUUID(),
          },
        });
        await stampCalendarRead(id);
        const { lastIngestAt } = await tx.sokoBotIntegration.findUniqueOrThrow({
          where: { id },
        });
        expect(Math.abs(Number(lastIngestAt) - +now)).toBeLessThanOrEqual(1);
      });
    });

    it("writes a connected calendar's stored copy and sync times in UTC", async () => {
      await inSession(async (tx, now) => {
        const { workspaceId, userId } = await owner(tx, now);
        const bot = await tx.sokoBot.create({ data: { workspaceId, userId } });
        const connection = await tx.sokoBotIntegration.create({
          data: {
            sokoBotId: bot.id,
            provider: "googlecalendar",
            status: "ACTIVE",
            composioAccountId: randomUUID(),
          },
        });
        const { id } = connection;
        const before = Date.now();
        await ensureSyncRows([userId], id);
        const claimedAt = new Date();
        // Only this test's connection: others in the database stay unclaimed.
        expect(
          await claimConnections({
            now: claimedAt,
            limit: 1,
            owners: [userId],
            force: true,
            integrationId: id,
          }),
        ).toHaveLength(1);
        const sync = await tx.connectedCalendarSync.findUniqueOrThrow({
          where: { integrationId: id },
        });
        // An offset bug moves these by hours; the two clocks differ by less.
        expect(Math.abs(+sync.nextAttemptAt - before)).toBeLessThan(60_000);
        expect(Number(sync.leasedUntil) - +claimedAt).toBe(5 * MINUTE_MS);

        await tx.connectedCalendarSync.update({
          where: { integrationId: id },
          data: {
            syncedAt: now,
            windowFrom: new Date("2026-01-01T00:00:00.000Z"),
            windowTo: new Date("2028-01-01T00:00:00.000Z"),
          },
        });
        const ownWrite = { ...connection, ownerId: userId };
        const startsAt = "2026-12-20T10:00:00.000Z";
        await putOwnEvent(
          ownWrite,
          {
            provider: "googlecalendar",
            id: "evt-1",
            title: "Standup",
            startsAt,
            endsAt: "2026-12-20T10:30:00.000Z",
            allDay: false,
            location: null,
            attendees: [],
            organizer: null,
            description: null,
            link: null,
          },
          [userId],
        );
        const stored = await tx.connectedCalendarEvent.findFirstOrThrow({
          where: { integrationId: id },
        });
        expect(stored.startsAt.toISOString()).toBe(startsAt);
        expect(Math.abs(+stored.syncedAt - Date.now())).toBeLessThan(60_000);
        const read = await readStoredEvents(
          [id],
          {
            from: new Date("2026-12-20T00:00:00.000Z"),
            to: new Date("2026-12-21T00:00:00.000Z"),
          },
          { workspaceId, viewerId: userId },
          { since: new Date(0), owners: [userId] },
        );
        expect(read.get(id)?.events?.[0]?.startsAt).toBe(startsAt);

        await dropOwnEvent(ownWrite, "evt-1", [userId]);
        const deleted = await tx.connectedCalendarEvent.findFirstOrThrow({
          where: { integrationId: id },
        });
        expect(Math.abs(Number(deleted.deletedAt) - Date.now())).toBeLessThan(
          60_000,
        );
      });
    });
  },
);
