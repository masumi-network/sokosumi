/**
 * Profiles the three chat room routes against a local PostgreSQL database
 * seeded with realistic production-scale data (no Neon required):
 *   - GET  /v1/chats/rooms
 *   - GET  /v1/chats/rooms/:id
 *   - POST /v1/chats/rooms/:id/read
 *
 * Usage (from apps/core):
 *   DATABASE_URL="postgresql://postgres@127.0.0.1:5439/sokosumi_bench" \
 *   DATABASE_SCHEMA_SHARED=shared DATABASE_SCHEMA_MAINNET=mainnet DATABASE_SCHEMA_PREPROD=preprod \
 *   pnpm exec tsx scripts/bench-chat-rooms.mts
 *
 * Set SEED=0 to reuse already-seeded benchmark data.
 * Set EXPLAIN=1 to print EXPLAIN (ANALYZE, BUFFERS) for the unread count query.
 * Set RUNS=20 to change timed iterations per route.
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { envDefaults } from "../src/test/env-defaults";

// Apply safe test env defaults without overriding DATABASE_URL / DATABASE_SCHEMA_*.
for (const [key, value] of Object.entries(envDefaults)) {
  if (process.env[key] === undefined) {
    process.env[key] = value;
  }
}
process.env.DATABASE_SCHEMA_SHARED ??= "shared";
process.env.DATABASE_SCHEMA_MAINNET ??= "mainnet";
process.env.DATABASE_SCHEMA_PREPROD ??= "preprod";

const RUNS = Number(process.env.RUNS ?? 20);
const SEED = process.env.SEED !== "0";
const SHOW_EXPLAIN = process.env.EXPLAIN === "1";

// Safety guard: this script seeds and deletes benchmark rows, so refuse any
// database URL that does not point at localhost / 127.0.0.1 / ::1.
function assertLocalDatabaseUrl(rawUrl: string | undefined): void {
  if (!rawUrl) {
    throw new Error("DATABASE_URL must be set to a local PostgreSQL URL.");
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("DATABASE_URL is not a valid URL.");
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host !== "localhost" &&
    host !== "127.0.0.1" &&
    host !== "::1" &&
    host !== "[::1]"
  ) {
    throw new Error(
      `Refusing to run bench-chat-rooms against non-local database host "${host}". Use a local PostgreSQL instance.`,
    );
  }
}
assertLocalDatabaseUrl(process.env.DATABASE_URL);

// Instrument pg Client.prototype.query before Prisma initializes its pool.
let recording = false;
interface QueryRecord {
  sql: string;
  ms: number;
}
let recordedQueries: QueryRecord[] = [];
const origQuery = Client.prototype.query;
Client.prototype.query = function (this: Client, ...args: unknown[]) {
  if (!recording) {
    return (origQuery as (...a: unknown[]) => unknown).apply(this, args);
  }
  const [first] = args as [unknown];
  const text =
    typeof first === "string"
      ? first
      : ((first as { text?: string } | undefined)?.text ?? "");
  const started = performance.now();
  const record = () => {
    recordedQueries.push({
      sql: text.replace(/\s+/g, " ").trim(),
      ms: performance.now() - started,
    });
  };
  const last = args.at(-1);
  if (typeof last === "function") {
    args[args.length - 1] = (...results: unknown[]) => {
      record();
      return (last as (...a: unknown[]) => unknown)(...results);
    };
  }
  const result = (origQuery as (...a: unknown[]) => unknown).apply(this, args);
  if (result instanceof Promise) void result.then(record, () => {});
  return result;
} as never;

const { default: prisma } = await import("@/lib/db/prisma");
const { default: mountListRooms } = await import("@/routes/v1/chats/rooms/get");
const { default: mountGetRoom } = await import(
  "@/routes/v1/chats/rooms/[id]/get"
);
const { default: mountReadRoom } = await import(
  "@/routes/v1/chats/rooms/[id]/read/post"
);

const BENCH_ORG_ID = "01950000-0000-7000-8000-000000000001";
const BENCH_USER_ID = "bench-user-main";

async function seedDatabase(): Promise<{
  busyRoomId: string;
  roomIds: string[];
}> {
  const existing = await prisma.organization.findUnique({
    where: { id: BENCH_ORG_ID },
    select: { id: true },
  });
  if (existing && !SEED) {
    const rooms = await prisma.chatRoom.findMany({
      where: { userMembers: { some: { userId: BENCH_USER_ID } } },
      select: { id: true },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    });
    return { busyRoomId: rooms[0].id, roomIds: rooms.map((r) => r.id) };
  }

  console.log("Seeding realistic local benchmark dataset...");
  const t0 = performance.now();

  // Clean previous bench data if re-seeding
  await prisma.$executeRawUnsafe(
    `DELETE FROM shared.chat_room WHERE "createdByUserId" LIKE 'bench-user-%'`,
  );
  await prisma.$executeRawUnsafe(
    `DELETE FROM shared.notification WHERE "userId" LIKE 'bench-user-%'`,
  );
  await prisma.$executeRawUnsafe(
    `DELETE FROM shared.member WHERE "organizationId" = $1`,
    BENCH_ORG_ID,
  );
  await prisma.$executeRawUnsafe(
    `DELETE FROM shared.organization WHERE id = $1`,
    BENCH_ORG_ID,
  );
  await prisma.$executeRawUnsafe(
    `DELETE FROM shared."user" WHERE id LIKE 'bench-user-%'`,
  );
  await prisma.$executeRawUnsafe(
    `DELETE FROM shared.coworker WHERE id = 'bench-coworker-1'`,
  );
  await prisma.$executeRawUnsafe(
    `DELETE FROM shared.vendor WHERE id = '01950000-0000-7000-8000-000000000002'::uuid`,
  );

  // Create 15 users + org + vendor + coworker
  const userIds = [
    BENCH_USER_ID,
    ...Array.from({ length: 14 }, (_, i) => `bench-user-${i + 1}`),
  ];
  await prisma.$executeRawUnsafe(
    `INSERT INTO shared."user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     SELECT uid, 'Bench User ' || idx, uid || '@bench.test', true, NOW() - INTERVAL '90 days', NOW()
     FROM unnest($1::text[]) WITH ORDINALITY AS t(uid, idx)`,
    userIds,
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO shared.organization (id, name, slug, "createdAt")
     VALUES ($1, 'Bench Org', 'bench-org', NOW() - INTERVAL '90 days')`,
    BENCH_ORG_ID,
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO shared.member (id, "organizationId", "userId", role, "createdAt")
     SELECT gen_random_uuid()::text, $1, uid, CASE WHEN uid = $2 THEN 'owner' ELSE 'member' END, NOW() - INTERVAL '90 days'
     FROM unnest($3::text[]) AS t(uid)`,
    BENCH_ORG_ID,
    BENCH_USER_ID,
    userIds,
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO shared.vendor (id, slug, name, "createdAt", "updatedAt")
     VALUES ('01950000-0000-7000-8000-000000000002'::uuid, 'bench-vendor', 'Bench Vendor', NOW() - INTERVAL '90 days', NOW())`,
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO shared.coworker (id, slug, name, "vendorId", "createdAt", "updatedAt")
     VALUES ('bench-coworker-1', 'bench-coworker', 'Bench Coworker', '01950000-0000-7000-8000-000000000002'::uuid, NOW() - INTERVAL '90 days', NOW())`,
  );

  // Create 60 rooms: 45 org channels + 15 personal directs
  const roomIds: string[] = [];
  for (let i = 0; i < 60; i++) {
    roomIds.push(randomUUID());
  }
  const now = Date.now();
  for (let i = 0; i < roomIds.length; i++) {
    const isDirect = i >= 45;
    const updatedAt = new Date(now - i * 60_000);
    await prisma.$executeRawUnsafe(
      `INSERT INTO shared.chat_room (id, "organizationId", name, slug, kind, "directKey", discoverability, "createdByUserId", "createdAt", "updatedAt")
       VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, NOW() - INTERVAL '60 days', $9)`,
      roomIds[i],
      isDirect ? null : BENCH_ORG_ID,
      isDirect ? `Direct ${i}` : `Channel ${i}`,
      isDirect ? null : `bench-channel-${i}`,
      isDirect ? "direct" : "channel",
      isDirect ? `${BENCH_USER_ID}:bench-user-${(i % 14) + 1}:${i}` : null,
      isDirect ? null : "public",
      BENCH_USER_ID,
      updatedAt,
    );
  }

  // Add members (main user in all 60 rooms; 6 other users in each channel; 1 peer in each direct)
  for (let i = 0; i < roomIds.length; i++) {
    const isDirect = i >= 45;
    const members = isDirect
      ? [BENCH_USER_ID, `bench-user-${(i % 14) + 1}`]
      : userIds.slice(0, 7);
    await prisma.$executeRawUnsafe(
      `INSERT INTO shared.chat_room_user_member (id, "roomId", "userId", access, "createdAt")
       SELECT gen_random_uuid(), $1::uuid, uid, 'member', NOW() - INTERVAL '60 days'
       FROM unnest($2::text[]) AS t(uid)`,
      roomIds[i],
      members,
    );
    // Read states for members (main user read up to 2 hours ago, so most messages are historical read, a few unread)
    await prisma.$executeRawUnsafe(
      `INSERT INTO shared.chat_room_read_state (id, "roomId", "userId", "lastReadAt", "createdAt", "updatedAt")
       SELECT gen_random_uuid(), $1::uuid, uid,
         CASE WHEN uid = $3 THEN NOW() - INTERVAL '2 hours' ELSE NOW() - INTERVAL '1 day' END,
         NOW() - INTERVAL '60 days', NOW()
       FROM unnest($2::text[]) AS t(uid)`,
      roomIds[i],
      members,
      BENCH_USER_ID,
    );
  }

  // Seed ~40,000 messages across the 60 rooms using generate_series in SQL (super fast!)
  // Top 10 rooms: 1,500 top-level messages + 300 thread replies each = 18,000
  // Remaining 50 rooms: 350 top-level messages + 70 thread replies each = 21,000
  // Total: 39,000 messages!
  for (let i = 0; i < roomIds.length; i++) {
    const topCount = i < 10 ? 1500 : 350;
    const threadCount = i < 10 ? 30 : 7;
    const repliesPerThread = 10;
    const roomId = roomIds[i];

    // Insert top-level messages spread over 60 days, with last 3 messages within last 1 hour (unread!)
    await prisma.$executeRawUnsafe(
      `INSERT INTO shared.chat_room_message (id, "roomId", "senderUserId", content, metadata, "createdAt")
       SELECT
         gen_random_uuid(),
         $1::uuid,
         CASE WHEN gs % 5 = 0 THEN $2 ELSE 'bench-user-' || ((gs % 6) + 1) END,
         'Message #' || gs || ' in room ' || $3,
         CASE WHEN gs % 10 = 0 THEN '{"source":"web","links":[]}'::jsonb ELSE NULL END,
         CASE
           WHEN gs > $4 - 3 THEN NOW() - ((($4 - gs) * 10) || ' minutes')::interval
           ELSE NOW() - INTERVAL '60 days' + ((gs::double precision / $4) * INTERVAL '59 days 20 hours')
         END
       FROM generate_series(1, $4) AS gs`,
      roomId,
      BENCH_USER_ID,
      i,
      topCount,
    );

    // Pick `threadCount` parent messages and add `repliesPerThread` replies each
    // Some parents authored by BENCH_USER_ID so BENCH_USER_ID is a thread participant
    await prisma.$executeRawUnsafe(
      `WITH parents AS (
         SELECT id, "createdAt", row_number() OVER (ORDER BY "createdAt" DESC) AS rn
         FROM shared.chat_room_message
         WHERE "roomId" = $1::uuid AND "parentMessageId" IS NULL
         LIMIT $2
       )
       INSERT INTO shared.chat_room_message (id, "roomId", "parentMessageId", "senderUserId", content, "createdAt")
       SELECT
         gen_random_uuid(),
         $1::uuid,
         p.id,
         CASE WHEN r = 1 THEN $3 ELSE 'bench-user-' || ((r % 6) + 1) END,
         'Reply #' || r || ' on thread ' || p.rn,
         CASE
           WHEN p.rn <= 2 AND r = $4 THEN NOW() - INTERVAL '15 minutes'
           ELSE p."createdAt" + (r || ' minutes')::interval
         END
       FROM parents p
       CROSS JOIN generate_series(1, $4) AS r`,
      roomId,
      threadCount,
      BENCH_USER_ID,
      repliesPerThread,
    );

    // Add thread read states for older threads (read 1 hour ago), leaving newest thread unread
    await prisma.$executeRawUnsafe(
      `INSERT INTO shared.chat_room_thread_read_state (id, "userId", "parentMessageId", "lastReadAt", "createdAt", "updatedAt")
       SELECT gen_random_uuid(), $2, p.id, NOW() - INTERVAL '1 hour', NOW() - INTERVAL '30 days', NOW()
       FROM (
         SELECT DISTINCT "parentMessageId" AS id
         FROM shared.chat_room_message
         WHERE "roomId" = $1::uuid AND "parentMessageId" IS NOT NULL
       ) p`,
      roomId,
      BENCH_USER_ID,
    );

    // Add chat_room_mention rows for ~8% of messages (simulating coworker/bot responses)
    await prisma.$executeRawUnsafe(
      `WITH msgs AS (
         SELECT id, "createdAt", row_number() OVER (ORDER BY "createdAt") AS rn
         FROM shared.chat_room_message
         WHERE "roomId" = $1::uuid
       ),
       pairs AS (
         SELECT m1.id AS src_id, m2.id AS resp_id, m2."createdAt" AS resp_at
         FROM msgs m1
         JOIN msgs m2 ON m2.rn = m1.rn + 1
         WHERE m1.rn % 12 = 1
       ),
       mark_bot AS (
         UPDATE shared.chat_room_message m
         SET "senderUserId" = NULL, "senderCoworkerId" = 'bench-coworker-1'
         FROM pairs
         WHERE m.id = pairs.resp_id
       )
       INSERT INTO shared.chat_room_mention (id, "messageId", "coworkerId", status, "responseMessageId", "createdAt", "updatedAt")
       SELECT gen_random_uuid(), src_id, 'bench-coworker-1', 'responded', resp_id, resp_at, resp_at + INTERVAL '5 seconds'
       FROM pairs
       ON CONFLICT DO NOTHING`,
      roomId,
    );

    // Add user mentions for BENCH_USER_ID on a few messages
    await prisma.$executeRawUnsafe(
      `INSERT INTO shared.chat_room_user_mention (id, "messageId", "userId", "createdAt")
       SELECT gen_random_uuid(), id, $2, "createdAt"
       FROM shared.chat_room_message
       WHERE "roomId" = $1::uuid AND "senderUserId" <> $2
       ORDER BY "createdAt" DESC
       LIMIT 5
       ON CONFLICT DO NOTHING`,
      roomId,
      BENCH_USER_ID,
    );

    // Add 2 pinned messages in top 10 rooms
    if (i < 10) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO shared.chat_room_pinned_message (id, "roomId", "messageId", "pinnedByUserId", "pinnedAt")
         SELECT gen_random_uuid(), $1::uuid, id, $2, NOW() - INTERVAL '1 day'
         FROM shared.chat_room_message
         WHERE "roomId" = $1::uuid AND "parentMessageId" IS NULL
         ORDER BY "createdAt" DESC
         LIMIT 2
         ON CONFLICT DO NOTHING`,
        roomId,
        BENCH_USER_ID,
      );
    }

    // Add chat_message_signal rows for ~15% of messages
    await prisma.$executeRawUnsafe(
      `INSERT INTO shared.chat_message_signal (id, "messageId", "roomId", state, probabilities, "addressedUserIds", "taggedAt", "createdAt", "updatedAt")
       SELECT
         gen_random_uuid(),
         id,
         $1::uuid,
         'tagged',
         CASE WHEN rn % 5 = 0 THEN '{"question": 0.9}'::jsonb ELSE '{"update": 0.8}'::jsonb END,
         CASE WHEN rn % 5 = 0 THEN ARRAY[$2]::text[] ELSE ARRAY[]::text[] END,
         "createdAt" + INTERVAL '2 seconds',
         "createdAt",
         "createdAt"
       FROM (
         SELECT id, "createdAt", row_number() OVER (ORDER BY "createdAt" DESC) AS rn
         FROM shared.chat_room_message
         WHERE "roomId" = $1::uuid
         LIMIT 50
       ) sub
       ON CONFLICT DO NOTHING`,
      roomId,
      BENCH_USER_ID,
    );
  }

  // Add unread CHAT notifications (some top-level, some thread replies) for BENCH_USER_ID
  await prisma.$executeRawUnsafe(
    `INSERT INTO shared.notification (id, "userId", "organizationId", kind, "referenceId", "eventId", "messageKey", "messageParams", "isRead", "createdAt")
     SELECT
       gen_random_uuid()::text,
       $1,
       $2,
       'CHAT'::shared."NotificationKind",
       m."roomId"::text,
       m.id::text,
       'chat.roomMention',
       '{}',
       false,
       m."createdAt"
     FROM (
       SELECT id, "roomId", "createdAt"
       FROM shared.chat_room_message
       WHERE "roomId" = ANY($3::uuid[]) AND "senderUserId" <> $1
       ORDER BY "createdAt" DESC
       LIMIT 40
     ) m
     ON CONFLICT DO NOTHING`,
    BENCH_USER_ID,
    BENCH_ORG_ID,
    roomIds.slice(0, 10),
  );

  // Add historical read notifications (5,000 rows) to make notification table realistic
  await prisma.$executeRawUnsafe(
    `INSERT INTO shared.notification (id, "userId", "organizationId", kind, "referenceId", "eventId", "messageKey", "messageParams", "isRead", "readAt", "createdAt")
     SELECT
       gen_random_uuid()::text,
       $1,
       $2,
       'CHAT'::shared."NotificationKind",
       $3,
       'hist-' || gs,
       'chat.roomMessage',
       '{}',
       true,
       NOW() - INTERVAL '1 day',
       NOW() - INTERVAL '2 days'
     FROM generate_series(1, 5000) AS gs`,
    BENCH_USER_ID,
    BENCH_ORG_ID,
    roomIds[0],
  );

  // ANALYZE so Postgres planner has real statistics!
  await prisma.$executeRawUnsafe(`ANALYZE shared.chat_room`);
  await prisma.$executeRawUnsafe(`ANALYZE shared.chat_room_user_member`);
  await prisma.$executeRawUnsafe(`ANALYZE shared.chat_room_message`);
  await prisma.$executeRawUnsafe(`ANALYZE shared.chat_room_read_state`);
  await prisma.$executeRawUnsafe(`ANALYZE shared.chat_room_thread_read_state`);
  await prisma.$executeRawUnsafe(`ANALYZE shared.chat_room_mention`);
  await prisma.$executeRawUnsafe(`ANALYZE shared.chat_room_user_mention`);
  await prisma.$executeRawUnsafe(`ANALYZE shared.chat_room_pinned_message`);
  await prisma.$executeRawUnsafe(`ANALYZE shared.chat_message_signal`);
  await prisma.$executeRawUnsafe(`ANALYZE shared.notification`);

  console.log(`Seeded in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  return { busyRoomId: roomIds[0], roomIds };
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}

async function main() {
  const { busyRoomId, roomIds } = await seedDatabase();

  // Build Hono app with the three chat room routes mounted and pre-authenticated
  // userContext (mirrors warm Core route execution).
  const { OpenAPIHono } = await import("@hono/zod-openapi");
  const testApp = new OpenAPIHono<{
    Variables: {
      authContext: {
        actor: "user";
        userId: string;
        organizationId: string | null;
        role: string;
        activeOrganizationMembership?: {
          id: string;
          role: string;
        };
      };
      requestId: string;
    };
  }>();
  testApp.use("*", async (c, next) => {
    c.set("requestId", "bench-req");
    c.set("authContext", {
      actor: "user",
      userId: BENCH_USER_ID,
      organizationId: BENCH_ORG_ID,
      role: "user",
      activeOrganizationMembership: {
        id: "bench-member-main",
        role: "owner",
      },
    });
    await next();
  });
  mountListRooms(testApp as never);
  mountGetRoom(testApp as never);
  mountReadRoom(testApp as never);

  async function benchRoute(
    name: string,
    makeRequest: () => Promise<Response>,
    beforeEach?: () => Promise<void>,
  ) {
    // Warm up
    await beforeEach?.();
    const warmRes = await makeRequest();
    if (!warmRes.ok) {
      throw new Error(
        `${name} warmup failed: ${warmRes.status} ${await warmRes.text()}`,
      );
    }

    const times: number[] = [];
    const queryCounts: number[] = [];
    const perQueryTotals = new Map<string, number[]>();

    for (let i = 0; i < RUNS; i++) {
      await beforeEach?.();
      recordedQueries = [];
      recording = true;
      const started = performance.now();
      const res = await makeRequest();
      const elapsed = performance.now() - started;
      recording = false;
      if (!res.ok) {
        throw new Error(`${name} run ${i} failed: ${res.status}`);
      }
      times.push(elapsed);
      queryCounts.push(recordedQueries.length);
      for (const q of recordedQueries) {
        const key = q.sql.slice(0, 110);
        const list = perQueryTotals.get(key) ?? [];
        list.push(q.ms);
        perQueryTotals.set(key, list);
      }
    }

    const p50 = percentile(times, 0.5);
    const p95 = percentile(times, 0.95);
    const avgQueries =
      queryCounts.reduce((a, b) => a + b, 0) / queryCounts.length;
    console.log(
      `\n=== ${name} (${RUNS} runs) ===\n` +
        `  p50: ${p50.toFixed(1)} ms | p95: ${p95.toFixed(1)} ms | avg SQL statements: ${avgQueries.toFixed(1)}`,
    );

    const top = [...perQueryTotals.entries()]
      .map(([sql, msList]) => ({
        sql,
        p50: percentile(msList, 0.5),
        p95: percentile(msList, 0.95),
        callsPerReq: msList.length / RUNS,
        totalMsPerReq: msList.reduce((a, b) => a + b, 0) / RUNS,
      }))
      .sort((a, b) => b.totalMsPerReq - a.totalMsPerReq)
      .slice(0, 8);
    console.log("  Top SQL statements by avg ms/req:");
    for (const item of top) {
      console.log(
        `    ${item.totalMsPerReq.toFixed(1)} ms/req (p50 ${item.p50.toFixed(1)}, p95 ${item.p95.toFixed(1)}, x${item.callsPerReq.toFixed(1)}): ${item.sql}`,
      );
    }
  }

  await benchRoute("GET /v1/chats/rooms (limit=50)", () =>
    Promise.resolve(testApp.request("http://localhost/")),
  );

  await benchRoute("GET /v1/chats/rooms/:id (busy room)", () =>
    Promise.resolve(testApp.request(`http://localhost/${busyRoomId}`)),
  );

  await benchRoute(
    "POST /v1/chats/rooms/:id/read (busy room)",
    () =>
      Promise.resolve(
        testApp.request(`http://localhost/${busyRoomId}/read`, {
          method: "POST",
        }),
      ),
    async () => {
      // Reset read state to 2 hours ago and mark a few notifications unread so each /read run does real work
      await prisma.$executeRawUnsafe(
        `UPDATE shared.chat_room_read_state SET "lastReadAt" = NOW() - INTERVAL '2 hours'
         WHERE "roomId" = $1::uuid AND "userId" = $2`,
        busyRoomId,
        BENCH_USER_ID,
      );
      await prisma.$executeRawUnsafe(
        `UPDATE shared.notification SET "isRead" = false, "readAt" = NULL
         WHERE "userId" = $1 AND "referenceId" = $2 AND "messageKey" = 'chat.roomMention'`,
        BENCH_USER_ID,
        busyRoomId,
      );
    },
  );

  if (SHOW_EXPLAIN) {
    console.log(
      "\n=== EXPLAIN (ANALYZE, BUFFERS) for getChatRoomUnreadCounts (50 rooms) ===",
    );
    const ids50 = roomIds.slice(0, 50);
    const placeholders = ids50.map((_, i) => `$${i + 1}::uuid`).join(", ");
    const u = `$${ids50.length + 1}`;
    const explainSql = `
      EXPLAIN (ANALYZE, BUFFERS)
      SELECT
        combined."roomId" AS "roomId",
        combined.source AS "source",
        COUNT(*)::int AS "unreadCount"
      FROM (
        SELECT message.id, message."roomId", 'channel'::text AS source
        FROM shared.chat_room_message message
        LEFT JOIN shared.chat_room_read_state read_state
          ON read_state."roomId" = message."roomId"
          AND read_state."userId" = ${u}
        WHERE message."roomId" IN (${placeholders})
          AND message."parentMessageId" IS NULL
          AND message."deletedAt" IS NULL
          AND message."metadata"->'groupNameChange' IS NULL
          AND GREATEST(message."createdAt", (
            SELECT response_mention."updatedAt"
            FROM shared.chat_room_mention response_mention
            WHERE response_mention."responseMessageId" = message.id
              AND response_mention.status = 'responded'
          )) > COALESCE(read_state."lastReadAt", '-infinity'::timestamp)
          AND (message."senderUserId" IS NULL OR message."senderUserId" <> ${u})

        UNION ALL

        SELECT reply.id, reply."roomId", 'thread'::text AS source
        FROM shared.chat_room_message reply
        INNER JOIN shared.chat_room_message parent
          ON parent.id = reply."parentMessageId"
          AND parent."roomId" = reply."roomId"
        LEFT JOIN shared.chat_room_thread_read_state thread_read
          ON thread_read."parentMessageId" = parent.id
          AND thread_read."userId" = ${u}
        LEFT JOIN shared.chat_room_read_state room_read
          ON room_read."roomId" = reply."roomId"
          AND room_read."userId" = ${u}
        WHERE reply."roomId" IN (${placeholders})
          AND reply."parentMessageId" IS NOT NULL
          AND reply."deletedAt" IS NULL
          AND parent."deletedAt" IS NULL
          AND parent."parentMessageId" IS NULL
          AND (
            (
              thread_read."mutedAt" IS NULL
              AND (
                parent."senderUserId" = ${u}
                OR (parent."roomId", parent.id) IN (
                  SELECT own_reply."roomId", own_reply."parentMessageId"
                  FROM shared.chat_room_message own_reply
                  WHERE own_reply."senderUserId" = ${u}
                    AND own_reply."roomId" IN (${placeholders})
                    AND own_reply."parentMessageId" IS NOT NULL
                    AND own_reply."deletedAt" IS NULL
                )
                OR (parent."roomId", parent.id) IN (
                  SELECT um_msg."roomId", COALESCE(um_msg."parentMessageId", um_msg.id)
                  FROM shared.chat_room_user_mention um
                  INNER JOIN shared.chat_room_message um_msg
                    ON um_msg.id = um."messageId"
                  WHERE um."userId" = ${u}
                    AND um_msg."roomId" IN (${placeholders})
                    AND um_msg."deletedAt" IS NULL
                )
              )
            )
            OR EXISTS (
              SELECT 1
              FROM shared.chat_room_user_mention reply_mention
              WHERE reply_mention."userId" = ${u}
                AND reply_mention."messageId" = reply.id
            )
          )
          AND GREATEST(reply."createdAt", (
            SELECT response_mention."updatedAt"
            FROM shared.chat_room_mention response_mention
            WHERE response_mention."responseMessageId" = reply.id
              AND response_mention.status = 'responded'
          )) > COALESCE(thread_read."lastReadAt", room_read."createdAt", '-infinity'::timestamp)
          AND (reply."senderUserId" IS NULL OR reply."senderUserId" <> ${u})
      ) combined
      GROUP BY combined."roomId", combined.source
    `;
    const plan = await prisma.$queryRawUnsafe<Array<{ "QUERY PLAN": string }>>(
      explainSql,
      ...ids50,
      BENCH_USER_ID,
    );
    for (const row of plan) {
      console.log(row["QUERY PLAN"]);
    }
  }

  await prisma.$disconnect();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
