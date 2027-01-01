import { describe, expect, it, onTestFinished, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ default: {}, networkPrisma: () => ({}) }));

import {
  canSeePerson,
  companyAccess,
  companyRoleOf,
  holidayDaysTaken,
  leaveDays,
  mergeTeam,
  profileFromRooms,
  remainingDays,
  sumCommitted,
} from "./company.service";

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

describe("companyAccess", () => {
  it.each([
    ["owner", true, true],
    ["admin", true, false],
    ["member", false, false],
  ] as const)(
    "%s: manage %s, compensation %s",
    (role, manage, compensation) => {
      expect(companyAccess(role)).toEqual({ role, manage, compensation });
    },
  );

  it("maps the organization member roles", () => {
    expect(companyRoleOf("owner")).toBe("owner");
    expect(companyRoleOf("admin")).toBe("admin");
    expect(companyRoleOf("member")).toBe("member");
    expect(companyRoleOf("anything-else")).toBe("member");
  });

  it("lets a member see only the row linked to their account", () => {
    const member = { manage: false, userId: "u1" };
    expect(canSeePerson(member, { userId: "u1" })).toBe(true);
    expect(canSeePerson(member, { userId: "u2" })).toBe(false);
    expect(canSeePerson(member, { userId: null })).toBe(false);
    expect(canSeePerson({ manage: true, userId: "u9" }, { userId: null })).toBe(
      true,
    );
  });
});

describe("leave maths", () => {
  it("counts weekdays inclusive", () => {
    // Mon 2026-12-21 to Sun 2026-12-27: five weekdays.
    expect(leaveDays(day("2026-12-21"), day("2026-12-27"))).toBe(5);
    expect(leaveDays(day("2026-12-26"), day("2026-12-27"))).toBe(0);
    expect(leaveDays(day("2026-12-24"), day("2026-12-24"))).toBe(1);
    expect(leaveDays(day("2026-12-24"), day("2026-12-23"))).toBe(0);
  });

  it("counts only holidays, clipped to the year", () => {
    const leave = [
      {
        startsOn: day("2026-12-28"),
        endsOn: day("2027-01-05"),
        kind: "HOLIDAY",
      },
      { startsOn: day("2026-03-02"), endsOn: day("2026-03-03"), kind: "SICK" },
      {
        startsOn: day("2026-06-01"),
        endsOn: day("2026-06-05"),
        kind: "HOLIDAY",
      },
    ] as const;
    // 28-31 Dec 2026 are Mon-Thu (4) plus 1-5 June (5).
    expect(holidayDaysTaken(leave, 2026)).toBe(9);
    // 1-5 Jan 2027: Fri 1st, Mon 4th, Tue 5th.
    expect(holidayDaysTaken(leave, 2027)).toBe(3);
  });

  it("subtracts from the allowance, or has none", () => {
    expect(remainingDays(25, 9)).toBe(16);
    expect(remainingDays(null, 9)).toBeNull();
  });
});

describe("mergeTeam", () => {
  const account = (id: string, name: string, image: string | null = null) => ({
    id,
    name,
    email: `${id}@x.io`,
    image,
  });
  const row = (id: string, userId: string | null, name: string) =>
    ({
      id,
      userId,
      name,
      roleTitle: null,
      startDate: null,
      employmentType: null,
      location: null,
      managerId: null,
      notes: null,
      allowanceDays: 20,
    }) as never;

  it("lists every member, with their row when it exists, plus people without an account", () => {
    // Holiday days taken are counted for the current year.
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.setSystemTime(day("2026-06-15"));
    const people = mergeTeam(
      [account("u2", "Zoe", "https://img/zoe"), account("u1", "")],
      [row("r1", "u2", "typed name"), row("r9", null, "Contractor")],
      [
        {
          personId: "r1",
          startsOn: day("2026-06-01"),
          endsOn: day("2026-06-05"),
          kind: "HOLIDAY",
        },
      ],
    );
    expect(people.map((p) => [p.id, p.userId, p.name, p.image])).toEqual([
      ["r9", null, "Contractor", null],
      [null, "u1", "u1@x.io", null],
      ["r1", "u2", "Zoe", "https://img/zoe"],
    ]);
    // The account names the row; the row carries the allowance and the days.
    expect(people[2]).toMatchObject({ allowanceDays: 20, holidayDaysTaken: 5 });
    expect(people[1]).toMatchObject({
      allowanceDays: null,
      remainingDays: null,
    });
  });

  it("keeps a row whose account left the organization, as someone without one", () => {
    const people = mergeTeam([], [row("r1", "gone", "Left")], []);
    expect(people.map((p) => [p.id, p.userId])).toEqual([["r1", "gone"]]);
  });
});

describe("sumCommitted", () => {
  it("adds the committed cheques and skips the ones without an amount", () => {
    expect(
      sumCommitted([
        { committedUsd: 500_000 },
        { committedUsd: null },
        { committedUsd: 250_000 },
      ]),
    ).toBe(750_000);
    expect(sumCommitted([])).toBe(0);
  });
});

describe("profileFromRooms", () => {
  it("drafts from the newest room that has a readable company", () => {
    const draft = profileFromRooms([
      {
        company: { legalName: "Old GmbH" },
        createdAt: new Date("2026-01-01"),
      },
      { company: { nope: true }, createdAt: new Date("2026-03-01") },
      {
        company: { legalName: "utxo AG", vatId: "CHE-1" },
        createdAt: new Date("2026-02-01"),
      },
    ]);
    expect(draft).toEqual({
      legal: { legalName: "utxo AG", vatId: "CHE-1" },
      tradingName: null,
      headcount: null,
      description: null,
    });
  });

  it("is null without a room company", () => {
    expect(profileFromRooms([])).toBeNull();
    expect(
      profileFromRooms([{ company: null, createdAt: new Date() }]),
    ).toBeNull();
  });
});
