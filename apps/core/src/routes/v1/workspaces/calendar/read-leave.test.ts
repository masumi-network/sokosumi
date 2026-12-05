import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CalendarReadContext } from "./read-shared";

const findMany = vi.fn();
const memberCount = vi.fn();
vi.mock("@/lib/db/prisma", () => ({
  default: {
    companyLeave: { findMany: (...args: unknown[]) => findMany(...args) },
    member: { count: (...args: unknown[]) => memberCount(...args) },
  },
}));

const { readLeave } = await import("./read-leave");

const WORKSPACE = "11111111-1111-7111-8111-111111111111";

function row(userId: string | null) {
  return {
    id: "22222222-2222-7222-8222-222222222222",
    personId: "33333333-3333-7333-8333-333333333333",
    kind: "HOLIDAY",
    startsOn: new Date("2026-12-08T00:00:00.000Z"),
    endsOn: new Date("2026-12-12T00:00:00.000Z"),
    person: {
      name: "Anna Record",
      userId,
      user: userId ? { id: userId, name: "Anna", image: null } : null,
    },
  };
}

function read(options: CalendarReadContext["options"] = {}) {
  const ctx: CalendarReadContext = {
    workspaceId: WORKSPACE,
    userId: "viewer",
    query: {
      from: new Date("2026-12-10T00:00:00.000Z"),
      to: new Date("2026-12-11T00:00:00.000Z"),
      cursor: null,
      requestedCursor: null,
      limit: 50,
      scope: "workspace",
    },
    options,
  };
  return readLeave(ctx);
}

beforeEach(() => {
  memberCount.mockClear();
  memberCount.mockResolvedValue(1);
});

describe("readLeave", () => {
  it("names the member account a day of leave belongs to", async () => {
    findMany.mockResolvedValueOnce([row("user-anna")]);
    const { items } = await read();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "companyLeave",
      date: "2026-12-10",
      from: "2026-12-08",
      to: "2026-12-12",
      userId: "user-anna",
    });
  });

  it("gives null for a Team person without an account", async () => {
    findMany.mockResolvedValueOnce([row(null)]);
    const { items } = await read();
    expect(items[0]).toMatchObject({ userId: null });
  });

  it("asks whether the reader is the organization's owner or an admin", async () => {
    findMany.mockResolvedValueOnce([]);
    await read();
    expect(memberCount.mock.lastCall?.[0].where).toEqual({
      userId: "viewer",
      role: { in: ["owner", "admin"] },
      organization: { workspace: { id: WORKSPACE } },
    });
  });

  it("shows a member teammates' dates but not the kind", async () => {
    memberCount.mockResolvedValueOnce(0);
    findMany.mockResolvedValueOnce([
      { ...row("user-anna"), kind: "SICK" },
      { ...row("viewer"), kind: "SICK" },
    ]);
    const { items } = await read();
    expect(findMany.mock.lastCall?.[0].where).toMatchObject({
      workspaceId: WORKSPACE,
      person: {
        user: {
          members: {
            some: { organization: { workspace: { id: WORKSPACE } } },
          },
        },
      },
    });
    expect(items).toMatchObject([
      { leaveKind: null, personName: "Anna" },
      { leaveKind: "SICK" },
    ]);
  });

  it("uses the verified role without reading membership again", async () => {
    findMany.mockResolvedValueOnce([{ ...row("user-anna"), kind: "SICK" }]);
    const { items } = await read({ viewerManagesCompany: false });
    expect(items).toMatchObject([{ leaveKind: null, personName: "Anna" }]);
    expect(memberCount).not.toHaveBeenCalled();
  });

  it("shows an owner or admin everyone's leave with its kind", async () => {
    findMany.mockResolvedValueOnce([{ ...row(null), kind: "SICK" }]);
    const { items } = await read();
    expect(findMany.mock.lastCall?.[0].where).not.toHaveProperty("person");
    expect(items[0]).toMatchObject({
      leaveKind: "SICK",
      personName: "Anna Record",
    });
  });
});
