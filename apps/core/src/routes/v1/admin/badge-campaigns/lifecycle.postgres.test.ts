/**
 * A badge campaign's lifecycle on a real PostgreSQL. The raw statements ask
 * the database clock whether it has started or ended, so these tests also
 * freeze Core's clock on the wrong side of it: the row must stay as it was.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/routes/v1/admin/badge-campaigns/lifecycle.postgres.test.ts
 */

import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountDelete from "./[id]/delete";
import mountEnd from "./[id]/end/post";
import mountPatch from "./[id]/patch";
import mountStart from "./[id]/start/post";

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

const HOUR = 3_600_000;
const at = (hours: number) => new Date(Date.now() + hours * HOUR);
const ids: string[] = [];

async function campaign(feature: string, startsAt: Date, endsAt: Date) {
  const id = randomUUID();
  ids.push(id);
  await prisma.badgeCampaign.create({
    data: { id, feature, startsAt, endsAt },
  });
  return id;
}
// Two features, so the two never overlap.
const scheduled = () => campaign("DRIVE", at(1), at(3));
const running = () => campaign("TASKS", at(-1), at(3));

async function status(method: string, path: string, body?: unknown) {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  for (const mount of [mountDelete, mountEnd, mountPatch, mountStart])
    mount(app);
  const response = await app.request(`http://localhost${path}`, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  return response.status;
}

const stored = (id: string) =>
  prisma.badgeCampaign.findUnique({ where: { id } });

/** Runs `act` while Core's clock, not the database's, is `hours` off. */
async function withCoreClock<T>(hours: number, act: () => Promise<T>) {
  vi.useFakeTimers({ toFake: ["Date"], now: at(hours) });
  try {
    return await act();
  } finally {
    vi.useRealTimers();
  }
}

describe.skipIf(!enabled)("badge campaign lifecycle", () => {
  afterEach(async () => {
    await prisma.badgeCampaign.deleteMany({
      where: { id: { in: ids.splice(0) } },
    });
  });

  it("starts a scheduled campaign now, once", async () => {
    const id = await scheduled();
    expect(await status("POST", `/${id}/start`)).toBe(200);
    const row = await stored(id);
    expect(Math.abs(row!.startsAt.getTime() - Date.now())).toBeLessThan(60_000);
    expect(await status("POST", `/${id}/start`)).toBe(409);
    expect(await stored(id)).toEqual(row);
  });

  it("ends a running campaign now, once", async () => {
    const id = await running();
    expect(await status("POST", `/${id}/end`)).toBe(200);
    const row = await stored(id);
    expect(Math.abs(row!.endsAt.getTime() - Date.now())).toBeLessThan(60_000);
    expect(await status("POST", `/${id}/end`)).toBe(409);
    expect(await stored(id)).toEqual(row);
  });

  it("deletes a scheduled campaign, never a started one", async () => {
    const future = await scheduled();
    const started = await running();
    expect(await status("DELETE", `/${future}`)).toBeLessThan(300);
    expect(await stored(future)).toBeNull();
    expect(await status("DELETE", `/${started}`)).toBe(409);
    expect(await stored(started)).not.toBeNull();
  });

  it("moves a scheduled campaign, but never rewinds a started one", async () => {
    const window = { startsAt: at(2), endsAt: at(5) };
    const future = await scheduled();
    const started = await running();
    expect(await status("PATCH", `/${future}`, window)).toBe(200);
    expect(await stored(future)).toMatchObject(window);
    const before = await stored(started);
    expect(await status("PATCH", `/${started}`, window)).toBe(409);
    expect(await stored(started)).toEqual(before);
  });

  it.each([
    // Core believes the running campaign has not started yet.
    ["delete", running, -2, "DELETE", "", undefined],
    ["rewind", running, -2, "PATCH", "", { startsAt: at(2), endsAt: at(5) }],
    ["start", running, -2, "POST", "/start", undefined],
    // Core believes the scheduled campaign is already running.
    ["end", scheduled, 2, "POST", "/end", undefined],
  ] as const)(
    "takes the database's clock over Core's: no %s",
    async (_name, create, hours, method, path, body) => {
      const id = await create();
      const before = await stored(id);
      expect(
        await withCoreClock(hours, () => status(method, `/${id}${path}`, body)),
      ).toBe(409);
      expect(await stored(id)).toEqual(before);
    },
  );
});
