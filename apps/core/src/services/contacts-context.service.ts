/**
 * One compact line per known person for the packets a Soko Bot reads before
 * meetings and in its daily brief: who they are, who on the team knows them,
 * the last touchpoint and their lists. Unknown addresses get nothing.
 */
import type { MailAddress } from "@/lib/contacts/capture-extract";
import { contactReplyState } from "@/lib/contacts/reply-state";
import prisma from "@/lib/db/prisma";

const MAX_KNOWN_BY = 3;

interface MeetingContact {
  id: string;
  role: string | null;
}

export interface MeetingParticipantContact {
  id: string;
  name: string;
  kind: string;
  role: string | null;
  /** Compact Contacts dossier line (role, org, stage, lists, known by, last touchpoint, summary). */
  line: string | null;
}

/** An email channel is unique per workspace. A channel match alone does not identify an invitee by name. */
export async function meetingContactMailboxes(
  workspaceId: string,
  emails: readonly string[],
) {
  if (!emails.length) return [];
  return prisma.contactChannel.findMany({
    where: {
      workspaceId,
      type: "EMAIL",
      value: { in: [...new Set(emails)] },
      contact: {
        workspaceId,
        mergedIntoId: null,
        archivedAt: null,
      },
    },
    select: {
      value: true,
      contact: {
        select: {
          id: true,
          kind: true,
          name: true,
          role: true,
          organization: true,
        },
      },
    },
  });
}

export function inviteNamesPerson(
  inviteName: string | null | undefined,
  contact: { name: string; kind: string },
): inviteName is string {
  return (
    !!inviteName &&
    contact.kind === "PERSON" &&
    inviteName.trim().toLowerCase() === contact.name.trim().toLowerCase()
  );
}

/** Add a role and detail link only when Contacts and this invitation identify the same person. */
export async function confirmedMeetingContacts(
  workspaceId: string,
  guests: readonly MailAddress[],
): Promise<Map<string, MeetingContact>> {
  const names = new Map(
    guests.flatMap(({ email, name }) => (name ? [[email, name] as const] : [])),
  );
  const matches = new Map<string, MeetingContact>();
  if (!names.size) return matches;
  const channels = await meetingContactMailboxes(workspaceId, [
    ...names.keys(),
  ]);
  for (const { value, contact } of channels) {
    if (!inviteNamesPerson(names.get(value), contact)) continue;
    const role = [contact.role, contact.organization]
      .filter(Boolean)
      .join(" @ ");
    matches.set(value, { id: contact.id, role: role || null });
  }
  return matches;
}

/**
 * Resolves Contacts records for meeting participants by exact workspace email —
 * including bare email invites that carry no display name. Skips a PERSON match
 * only when the calendar invitation explicitly names a different person.
 */
export async function meetingParticipantContacts(input: {
  workspaceId: string;
  guests: readonly MailAddress[];
  timeZone: string;
}): Promise<Map<string, MeetingParticipantContact>> {
  const emails = [
    ...new Set(input.guests.map(({ email }) => email.toLowerCase())),
  ];
  const matches = new Map<string, MeetingParticipantContact>();
  if (!emails.length) return matches;
  const inviteNames = new Map(
    input.guests.map(({ email, name }) => [email.toLowerCase(), name ?? null]),
  );
  const [channels, lines] = await Promise.all([
    meetingContactMailboxes(input.workspaceId, emails),
    contactLinesByEmail({
      workspaceId: input.workspaceId,
      emails,
      timeZone: input.timeZone,
    }),
  ]);
  for (const { value, contact } of channels) {
    const email = value.toLowerCase();
    const inviteName = inviteNames.get(email);
    if (
      inviteName &&
      contact.kind === "PERSON" &&
      !inviteNamesPerson(inviteName, contact)
    ) {
      continue;
    }
    const role = [contact.role, contact.organization]
      .filter(Boolean)
      .join(" @ ");
    matches.set(email, {
      id: contact.id,
      name: contact.name,
      kind: contact.kind,
      role: role || null,
      line: lines.get(email) ?? null,
    });
  }
  return matches;
}

function shortDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

const CHANNEL_WORD: Record<string, string> = {
  EMAIL: "email",
  MEETING: "meeting",
  SLACK: "Slack",
  CALL: "call",
  MANUAL: "note",
  OTHER: "touchpoint",
};

/** Contact line per lowercased email, for the emails that are contacts. */
export async function contactLinesByEmail(input: {
  workspaceId: string;
  emails: readonly string[];
  timeZone: string;
}): Promise<Map<string, string>> {
  const emails = [...new Set(input.emails.map((email) => email.toLowerCase()))];
  const lines = new Map<string, string>();
  if (emails.length === 0) return lines;
  const channels = await prisma.contactChannel.findMany({
    where: {
      workspaceId: input.workspaceId,
      type: "EMAIL",
      value: { in: emails },
      contact: { mergedIntoId: null, archivedAt: null },
    },
    select: {
      value: true,
      contact: {
        select: {
          id: true,
          name: true,
          organization: true,
          role: true,
          stage: true,
          kind: true,
          summary: true,
          lastInboundAt: true,
          awaitingReplySince: true,
          listMemberships: {
            select: { list: { select: { name: true } } },
            take: 4,
          },
          interactions: {
            orderBy: { occurredAt: "desc" },
            take: 1,
            select: {
              occurredAt: true,
              channel: true,
              summary: true,
              user: { select: { name: true } },
            },
          },
        },
      },
    },
  });
  if (channels.length === 0) return lines;
  const contactIds = [...new Set(channels.map((row) => row.contact.id))];
  const knownBy = await prisma.contactInteraction.groupBy({
    by: ["contactId", "userId"],
    where: { contactId: { in: contactIds }, userId: { not: null } },
    _count: { _all: true },
  });
  const userIds = [
    ...new Set(
      knownBy.flatMap((group) => (group.userId ? [group.userId] : [])),
    ),
  ];
  const names = new Map(
    (
      await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, name: true },
      })
    ).map((user) => [user.id, user.name]),
  );
  for (const { value, contact } of channels) {
    const parts = [contact.name];
    const job = [contact.role, contact.organization]
      .filter(Boolean)
      .join(" @ ");
    if (job) parts[0] = `${contact.name} — ${job}`;
    parts.push(contact.stage.toLowerCase());
    if (contact.kind === "ORGANIZATION")
      parts.push("an organization or shared inbox, not one person");
    const reply = contactReplyState(contact);
    if (contact.awaitingReplySince && reply)
      parts.push(
        `${reply === "NO_REPLY" ? "no reply" : "awaiting their reply"} since ${shortDate(contact.awaitingReplySince, input.timeZone)}`,
      );
    const lists = contact.listMemberships.map(
      (membership) => membership.list.name,
    );
    if (lists.length) parts.push(`lists: ${lists.join(", ")}`);
    const team = knownBy
      .filter((group) => group.contactId === contact.id && group.userId)
      .sort((a, b) => b._count._all - a._count._all)
      .slice(0, MAX_KNOWN_BY)
      .map(
        (group) =>
          `${names.get(group.userId ?? "") ?? "a teammate"} (${group._count._all})`,
      );
    if (team.length) parts.push(`known by ${team.join(", ")}`);
    const last = contact.interactions[0];
    if (last)
      parts.push(
        `last: ${shortDate(last.occurredAt, input.timeZone)}, ${last.user?.name ?? "a teammate"}, ${CHANNEL_WORD[last.channel] ?? "touchpoint"} "${last.summary.slice(0, 80)}"`,
      );
    if (contact.summary)
      parts.push(contact.summary.replace(/\s+/g, " ").slice(0, 160));
    lines.set(value, `${parts.join(" · ")} (contact ${contact.id})`);
  }
  return lines;
}

/** Addresses in "Name <a@b.com>" or bare form. */
export function emailsIn(values: readonly string[]): string[] {
  return values.flatMap((value) => {
    const match = /[\w.+'-]+@[\w-]+(\.[\w-]+)+/.exec(value);
    return match ? [match[0].toLowerCase()] : [];
  });
}

/**
 * "## People on your calendar" for the stand-up and the morning briefing:
 * the attendees who are contacts, at most `limit`. Empty when none are.
 */
export async function calendarPeopleBlock(input: {
  workspaceId: string;
  attendees: readonly string[];
  timeZone: string;
  limit?: number;
}): Promise<string[]> {
  const emails = emailsIn(input.attendees);
  const lines = await contactLinesByEmail({
    workspaceId: input.workspaceId,
    emails,
    timeZone: input.timeZone,
  });
  if (lines.size === 0) return [];
  const ordered = [
    ...new Set(
      emails.flatMap((email) => {
        const line = lines.get(email);
        return line ? [`- ${line}`] : [];
      }),
    ),
  ];
  return [
    "## People on your calendar (from Contacts)",
    ...ordered.slice(0, input.limit ?? 8),
    "",
  ];
}
