/**
 * What `@db.Date` columns take and give back today (Prisma 7): a `Date` at UTC
 * midnight, holding the UTC day, whatever zone the process runs in. A Prisma
 * major that returns text, or shifts a day, must fail here.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/date-only-columns.postgres.test.ts
 */

import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import prisma from "@/lib/db/prisma";
import { readContacts } from "@/routes/v1/workspaces/calendar/read-contacts";
import { readLeave } from "@/routes/v1/workspaces/calendar/read-leave";
import {
  type CompanyActor,
  createCompanyLeave,
  createCompanyPerson,
  createCompanyRound,
  exportCompanyLeaveCsv,
  updateCompanyPerson,
  updateCompanyRound,
} from "@/services/company.service";
import {
  importLinkedInConnections,
  parseLinkedInConnections,
} from "@/services/contact-linkedin-import.service";
import {
  inContactTransaction,
  updateContact,
  upsertContact,
} from "@/services/contacts.service";
import { recordSocialPerformanceSnapshot } from "@/services/social-performance-snapshots.service";
import { storedColumn } from "@/test/stored-column";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const userId = randomUUID();
const organizationId = randomUUID();
const workspaceId = randomUUID();
const projectId = randomUUID();
const contactActor = { workspaceId, userId, sokoBotId: null };
const company: CompanyActor = {
  workspaceId,
  organizationId,
  userId,
  role: "owner",
  manage: true,
  compensation: true,
};
const utcMidnight = (day: string) => new Date(`${day}T00:00:00.000Z`);

/** The calendar day in the caller's zone, around the year's end. */
function calendar(timeZone: string) {
  return {
    workspaceId,
    userId,
    query: {
      timeZone,
      from: new Date("2026-12-29T00:00:00Z"),
      to: new Date("2027-01-04T00:00:00Z"),
      cursor: null,
      limit: 100,
    },
    options: { viewerManagesCompany: true },
  } as never;
}

describe.runIf(enabled)("date-only columns on PostgreSQL", () => {
  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Dates",
        email: `dates-${userId}@sokosumi.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Dates",
        slug: `dates-${organizationId}`,
        members: { create: { userId, role: "owner" } },
      },
    });
    await prisma.workspace.create({
      data: { id: workspaceId, organizationId },
    });
    await prisma.project.create({
      data: { id: projectId, workspaceId, name: "Dates" },
    });
  });

  afterAll(async () => {
    await prisma.companyLeave.deleteMany({ where: { workspaceId } });
    await prisma.companyRound.deleteMany({ where: { workspaceId } });
    await prisma.companyPerson.deleteMany({ where: { workspaceId } });
    await prisma.contactList.deleteMany({ where: { workspaceId } });
    await prisma.contact.deleteMany({ where: { workspaceId } });
    await prisma.project.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  // CI runs in UTC; the zones far east and west of it show a shifted day.
  describe.each([
    ["UTC", 0],
    ["Pacific/Kiritimati", -840],
    ["Pacific/Pago_Pago", 660],
  ])("with the process in %s", (zone, offset) => {
    beforeAll(() => {
      process.env.TZ = zone;
      expect(new Date("2026-01-01T00:00:00Z").getTimezoneOffset()).toBe(offset);
    });
    afterAll(() => {
      process.env.TZ = "UTC";
    });
    afterEach(async () => {
      vi.useRealTimers();
      await prisma.companyLeave.deleteMany({ where: { workspaceId } });
      await prisma.contact.deleteMany({ where: { workspaceId } });
    });

    it("returns a Date at UTC midnight and keeps only the UTC day of a time", async () => {
      for (const [written, day] of [
        ["2026-12-31T00:00:00.000Z", "2026-12-31"],
        ["2026-12-31T23:59:59.999Z", "2026-12-31"],
        ["2027-01-01T00:00:00.000Z", "2027-01-01"],
        ["2027-01-01T00:30:00+01:00", "2026-12-31"],
      ] as const) {
        const contact = await prisma.contact.create({
          data: {
            workspaceId,
            name: written,
            createdByUserId: userId,
            followUpAt: new Date(written),
          },
        });
        expect(
          await storedColumn(sharedTable("contact"), "followUpAt", contact.id),
        ).toBe(day);
        expect(contact.followUpAt).toStrictEqual(utcMidnight(day));
        // A filter's time of day is dropped the same way.
        expect(
          await prisma.contact.count({
            where: { id: contact.id, followUpAt: new Date(written) },
          }),
        ).toBe(1);
        const raw = await prisma.$queryRaw<{ followUpAt: unknown }[]>`
          SELECT "followUpAt" FROM ${sharedTable("contact")}
          WHERE id = ${contact.id}::uuid`;
        expect(raw).toEqual([{ followUpAt: utcMidnight(day) }]);
      }
    });

    it("keeps the day of a person's dates, leave and rounds", async () => {
      const person = await createCompanyPerson(company, {
        name: "Ada",
        startDate: "2027-01-01",
      });
      const personId = person.id!;
      expect(person.startDate).toBe("2027-01-01");
      const detail = await updateCompanyPerson(company, personId, {
        dateOfBirth: "1990-12-31",
        compensation: { lastChangeAt: "2026-12-31" },
      });
      expect(detail).toMatchObject({
        dateOfBirth: "1990-12-31",
        compensation: { lastChangeAt: "2026-12-31" },
      });
      expect(
        await storedColumn(
          sharedTable("company_people"),
          "startDate",
          personId,
        ),
      ).toBe("2027-01-01");
      expect(
        await storedColumn(
          sharedTable("company_people"),
          "dateOfBirth",
          personId,
        ),
      ).toBe("1990-12-31");
      expect(
        await storedColumn(
          sharedTable("company_compensation"),
          "lastChangeAt",
          personId,
          "personId",
        ),
      ).toBe("2026-12-31");

      const leave = await createCompanyLeave(company, {
        personId,
        from: "2026-12-31",
        to: "2027-01-01",
        kind: "HOLIDAY",
      });
      expect(leave).toMatchObject({
        from: "2026-12-31",
        to: "2027-01-01",
        days: 2,
      });
      expect(
        await storedColumn(sharedTable("company_leave"), "startsOn", leave.id),
      ).toBe("2026-12-31");
      expect(
        await storedColumn(sharedTable("company_leave"), "endsOn", leave.id),
      ).toBe("2027-01-01");
      expect(await exportCompanyLeaveCsv(company)).toContain(
        "Ada,2026-12-31,2027-01-01,HOLIDAY,2,",
      );
      // The year's holiday days compare the returned Dates with Jan 1.
      vi.useFakeTimers({ toFake: ["Date"], now: utcMidnight("2026-12-31") });
      const thisYear = await updateCompanyPerson(company, personId, {});
      expect(thisYear.holidayDaysTaken).toBe(1);

      const entries = await readLeave(calendar(zone));
      expect(entries.items).toHaveLength(2);
      expect(entries.items[0]).toMatchObject({
        from: "2026-12-31",
        to: "2027-01-01",
      });

      const round = await createCompanyRound(company, {
        name: "Seed",
        closeDate: "2026-12-31",
      });
      expect(round.closeDate).toBe("2026-12-31");
      expect(
        await storedColumn(sharedTable("company_round"), "closeDate", round.id),
      ).toBe("2026-12-31");
      // Plain null clears a date to SQL NULL.
      await updateCompanyRound(company, round.id, { closeDate: null });
      expect(
        await storedColumn(sharedTable("company_round"), "closeDate", round.id),
      ).toBe("SQL NULL");
    });

    it("keeps a contact's follow-up day, on the calendar too", async () => {
      const { contact } = await inContactTransaction((tx) =>
        upsertContact(tx, contactActor, {
          name: "Grace",
          channels: [],
          upsert: false,
          followUpAt: "2026-12-31",
        }),
      );
      expect(contact.followUpAt).toBe("2026-12-31");
      expect(
        await storedColumn(sharedTable("contact"), "followUpAt", contact.id),
      ).toBe("2026-12-31");

      const entries = await readContacts(calendar(zone));
      expect(entries.items).toMatchObject([{ contactId: contact.id }]);
      // The day starts at the caller's midnight, so it is the same local day.
      expect(
        new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(
          new Date(entries.items[0]!.scheduledAt),
        ),
      ).toBe("2026-12-31");

      await inContactTransaction((tx) =>
        updateContact(tx, contactActor, contact.id, {
          version: contact.version,
          followUpAt: null,
        }),
      );
      expect(
        await storedColumn(sharedTable("contact"), "followUpAt", contact.id),
      ).toBe("SQL NULL");
    });

    it("keeps the day a LinkedIn export names", async () => {
      const slug = randomUUID();
      await importLinkedInConnections(
        contactActor,
        parseLinkedInConnections(
          `First Name,Last Name,URL,Connected On\nAlan,Turing,https://www.linkedin.com/in/${slug},31 Dec 2026\n`,
        ),
      );
      const connection =
        await prisma.contactLinkedInConnection.findFirstOrThrow({
          where: { workspaceId },
        });
      expect(connection.connectedOn).toStrictEqual(utcMidnight("2026-12-31"));
    });

    it("files a social snapshot under the UTC day of its fetch", async () => {
      const connection = await prisma.projectSocialConnection.create({
        data: {
          projectId,
          provider: "linkedin",
          externalAccountId: randomUUID(),
          composioConnectedAccountId: randomUUID(),
          connectorUserId: userId,
          status: "active",
        },
      });
      for (const fetchedAt of [
        "2026-12-31T23:59:59.999Z",
        "2027-01-01T00:00:00.000Z",
        "2027-01-01T13:00:00.000Z",
      ]) {
        await recordSocialPerformanceSnapshot(prisma, {
          connectionId: connection.id,
          metrics: [],
          fetchedAt: new Date(fetchedAt),
          profileFetchedAt: null,
        });
      }
      const rows = await prisma.socialPerformanceSnapshot.findMany({
        where: { connectionId: connection.id },
        orderBy: { date: "asc" },
      });
      // The second fetch of Jan 1 found its row by the same Date.
      expect(rows.map((row) => row.date)).toStrictEqual([
        utcMidnight("2026-12-31"),
        utcMidnight("2027-01-01"),
      ]);
      await prisma.projectSocialConnection.delete({
        where: { id: connection.id },
      });
    });
  });
});
