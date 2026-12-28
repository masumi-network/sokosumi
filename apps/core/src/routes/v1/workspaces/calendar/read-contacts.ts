import { sharedTable } from "@sokosumi/database/sql-tables";

import {
  toLocalDateKey,
  zonedDateTimeLocalToUtc,
} from "@/helpers/task-schedule";
import prisma from "@/lib/db/prisma";
import { contactFollowUpCalendarItemSchema } from "@/schemas/workspace-calendar.schema";

import {
  type CalendarReader,
  calendarEntrySource,
  calendarPerson,
  pageInMemory,
} from "./read-shared.js";

interface ContactFollowUpRow {
  id: string;
  name: string;
  organization: string | null;
  avatarUrl: string | null;
  nextStep: string | null;
  followUpAt: Date | null;
  workspaceId: string;
  ownerId: string | null;
  ownerName: string | null;
  ownerImage: string | null;
}

/**
 * Contact follow-ups, all-day, on every day the range touches in the
 * caller's time zone. Each sits at the start of its day.
 */
export const readContacts: CalendarReader = async (ctx) => {
  const { workspaceId, query } = ctx;
  const timeZone = query.timeZone ?? "UTC";
  const firstDay = toLocalDateKey(query.from, timeZone);
  const lastDay = toLocalDateKey(new Date(query.to.getTime() - 1), timeZone);
  // The member who added the contact owns its follow-up until Contacts has an owner field.
  const contacts = await prisma.$queryRaw<ContactFollowUpRow[]>`
    SELECT
      c.id,
      c.name,
      c.organization,
      c."avatarUrl",
      c."nextStep",
      c."followUpAt",
      c."workspaceId",
      u.id AS "ownerId",
      u.name AS "ownerName",
      u.image AS "ownerImage"
    FROM ${sharedTable("contact")} c
    LEFT JOIN ${sharedTable("user")} u ON u.id = c."createdByUserId"
    WHERE c."workspaceId" = ${workspaceId}::uuid
      AND c."archivedAt" IS NULL
      AND c."mergedIntoId" IS NULL
      AND c."followUpAt" >= ${firstDay}::date
      AND c."followUpAt" <= ${lastDay}::date
  `;
  return pageInMemory(
    contacts.flatMap(
      ({ followUpAt, ownerId, ownerName, ownerImage, ...contact }) => {
        const date = followUpAt?.toISOString().slice(0, 10);
        const scheduledAt =
          date && zonedDateTimeLocalToUtc(`${date}T00:00`, timeZone);
        const owner = ownerId
          ? { id: ownerId, name: ownerName ?? "", image: ownerImage }
          : null;
        return scheduledAt
          ? [
              contactFollowUpCalendarItemSchema.parse({
                kind: "contactFollowUp",
                id: `followup:${contact.id}`,
                scheduledAt: scheduledAt.toISOString(),
                contactId: contact.id,
                name: contact.name,
                organization: contact.organization,
                avatarUrl: contact.avatarUrl,
                nextStep: contact.nextStep,
                date,
                allDay: true,
                ...calendarEntrySource({
                  workspaceId: contact.workspaceId,
                  projectId: null,
                }),
                person: calendarPerson(owner),
              }),
            ]
          : [];
      },
    ),
    ctx,
  );
};
