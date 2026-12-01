/**
 * The Company tab: a workspace's profile, team, holidays and round
 * (docs/adr/0088-company-tab.md). Who sees what is decided here and nowhere
 * else: the owner sees everything, admins everything but compensation, a
 * member their own row and holidays.
 */
import type { z } from "@hono/zod-openapi";
import {
  type CompanyCompensation,
  type CompanyLeave,
  type CompanyPerson,
  type CompanyProfile,
  type CompanyRound,
  DataRoomEventKind,
  FundraisingStage,
  MemberRole,
  type Prisma,
} from "@sokosumi/database";
import { badRequest, forbidden, notFound } from "@/helpers/error";
import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import {
  type AuthenticationContext,
  requireOwnerUserContext,
} from "@/middleware/auth";
import type { WorkspaceContext } from "@/middleware/workspace";
import type {
  CompanyCompensationDto,
  CompanyDto,
  CompanyLeaveDto,
  CompanyPersonDto,
  CompanyProfileDto,
  CompanyRole,
  CompanyRoundDto,
  companyCompensationHistoryEntrySchema,
  companyPersonDetailSchema,
  companyProfileReadSchema,
  createCompanyLeaveRequestSchema,
  createCompanyPersonRequestSchema,
  createCompanyRoundRequestSchema,
  putCompanyProfileRequestSchema,
  updateCompanyPersonRequestSchema,
  updateCompanyRoundRequestSchema,
} from "@/schemas/company.schema";
import {
  cleanDataRoomCompany,
  type DataRoomCompany,
  readDataRoomCompany,
} from "@/schemas/data-room-company.schema";
import { dataRoomName } from "@/services/data-room-email.service";
import { listDataRoomFiles } from "@/services/data-room-files.service";
import { fundraisingEnabled } from "@/services/fundraising.service";

/** The folder of a data room the Fundraising page shows and uploads into. */
export const ROOM_DOCUMENTS_FOLDER = "Documents";

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------

export interface CompanyAccess {
  role: CompanyRole;
  manage: boolean;
  compensation: boolean;
}

export interface CompanyActor extends CompanyAccess {
  workspaceId: string;
  organizationId: string;
  userId: string;
}

/** The one rule: owner sees all, admin all but compensation, member only their own. */
export function companyAccess(role: CompanyRole): CompanyAccess {
  return {
    role,
    manage: role === "owner" || role === "admin",
    compensation: role === "owner",
  };
}

export function companyRoleOf(memberRole: string): CompanyRole {
  if (memberRole === MemberRole.OWNER) return "owner";
  if (memberRole === MemberRole.ADMIN) return "admin";
  return "member";
}

/** What a member's account lends their row: name, email and picture. */
export interface CompanyAccount {
  id: string;
  name: string;
  email: string;
  image: string | null;
}

const ACCOUNT_SELECT = { id: true, name: true, email: true, image: true };

/** Whether the actor may see a person's row. */
export function canSeePerson(
  actor: Pick<CompanyActor, "manage" | "userId">,
  person: Pick<CompanyPerson, "userId">,
): boolean {
  return (
    actor.manage || (person.userId !== null && person.userId === actor.userId)
  );
}

/**
 * The caller on the Company tab: an interactive member of the workspace's
 * organization. A personal workspace has no Company, so it answers 404.
 */
export async function resolveCompanyActor(
  auth: AuthenticationContext,
  workspace: WorkspaceContext,
): Promise<CompanyActor> {
  const user = requireOwnerUserContext(
    auth,
    "Company records are for people, not agents",
  );
  if (!workspace.organizationId)
    throw notFound("Company is for organization workspaces");
  const member = await prisma.member.findUnique({
    where: {
      userId_organizationId: {
        userId: user.userId,
        organizationId: workspace.organizationId,
      },
    },
    select: { role: true },
  });
  if (!member) throw forbidden("You are not a member of this organization");
  return {
    ...companyAccess(companyRoleOf(member.role)),
    workspaceId: workspace.workspaceId,
    organizationId: workspace.organizationId,
    userId: user.userId,
  };
}

/** The people rows the actor may read, as a Prisma filter. */
export function visiblePeopleWhere(
  actor: CompanyActor,
): Prisma.CompanyPersonWhereInput {
  return actor.manage
    ? { workspaceId: actor.workspaceId }
    : { workspaceId: actor.workspaceId, userId: actor.userId };
}

/** Whether the user is the owner or an admin of the workspace's organization. */
export async function managesCompany(
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const count = await prisma.member.count({
    where: {
      userId,
      role: { in: [MemberRole.OWNER, MemberRole.ADMIN] },
      organization: { workspace: { id: workspaceId } },
    },
  });
  return count > 0;
}

/**
 * The leave rows a user may see in a workspace: all of them for the
 * organization's owner or an admin; for a member, the leave of everyone who
 * is still a member of the organization, so teammates know who is away. The caller hides the
 * kind of someone else's leave from a member. The Calendar reads with this.
 */
export function leaveVisibleWhere(
  workspaceId: string,
  manage: boolean,
): Prisma.CompanyLeaveWhereInput {
  return manage
    ? { workspaceId }
    : {
        workspaceId,
        // Still a member: someone who left the organization keeps no dates.
        person: {
          user: {
            members: {
              some: { organization: { workspace: { id: workspaceId } } },
            },
          },
        },
      };
}

// ---------------------------------------------------------------------------
// Pure maths
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

function utcDay(value: Date): Date {
  return new Date(
    Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()),
  );
}

/** Weekdays from `from` to `to`, inclusive; 0 when `to` is before `from`. */
export function leaveDays(from: Date, to: Date): number {
  // ponytail: Monday to Friday, no public-holiday calendar; add one per
  // location when a team asks for it.
  let days = 0;
  for (
    let day = utcDay(from).getTime();
    day <= utcDay(to).getTime();
    day += DAY_MS
  ) {
    const weekday = new Date(day).getUTCDay();
    if (weekday !== 0 && weekday !== 6) days += 1;
  }
  return days;
}

/** Holiday weekdays a person took in `year`, from their leave rows. */
export function holidayDaysTaken(
  leave: readonly Pick<CompanyLeave, "startsOn" | "endsOn" | "kind">[],
  year: number,
): number {
  const yearStart = new Date(Date.UTC(year, 0, 1));
  const yearEnd = new Date(Date.UTC(year, 11, 31));
  return leave
    .filter((row) => row.kind === "HOLIDAY")
    .reduce(
      (sum, row) =>
        sum +
        leaveDays(
          row.startsOn < yearStart ? yearStart : row.startsOn,
          row.endsOn > yearEnd ? yearEnd : row.endsOn,
        ),
      0,
    );
}

/** Allowance minus the year's holiday days; null without an allowance. */
export function remainingDays(
  allowanceDays: number | null,
  taken: number,
): number | null {
  return allowanceDays === null ? null : allowanceDays - taken;
}

/** What investors committed on the Fundraising board, in whole US dollars. */
export function sumCommitted(
  prospects: readonly { committedUsd: number | null }[],
): number {
  return prospects.reduce((sum, row) => sum + (row.committedUsd ?? 0), 0);
}

/**
 * The profile draft to show when none is stored: the newest room's company,
 * so nothing is typed twice. Null when no room has one.
 */
export function profileFromRooms(
  rooms: readonly { company: unknown; createdAt: Date }[],
): CompanyProfileDto | null {
  const legal = [...rooms]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((room) => readDataRoomCompany(room.company))
    .find((company) => company !== null);
  return legal
    ? { legal, tradingName: null, headcount: null, description: null }
    : null;
}

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

function isoDate(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

function dateInput(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

function dateField(value: string | null | undefined): Date | null | undefined {
  return value === undefined
    ? undefined
    : value === null
      ? null
      : dateInput(value);
}

function profileDto(profile: CompanyProfile): CompanyProfileDto | null {
  const legal = readDataRoomCompany(profile.legal);
  return legal
    ? {
        legal,
        tradingName: profile.tradingName,
        headcount: profile.headcount,
        description: profile.description,
      }
    : null;
}

export function personDto(
  person: CompanyPerson,
  leave: readonly Pick<CompanyLeave, "startsOn" | "endsOn" | "kind">[],
  account: CompanyAccount | null = null,
  year = new Date().getUTCFullYear(),
): CompanyPersonDto {
  const taken = holidayDaysTaken(leave, year);
  return {
    id: person.id,
    name: account ? account.name || account.email : person.name,
    image: account?.image ?? null,
    roleTitle: person.roleTitle,
    startDate: isoDate(person.startDate),
    employmentType: person.employmentType,
    location: person.location,
    userId: person.userId,
    managerId: person.managerId,
    notes: person.notes,
    allowanceDays: person.allowanceDays,
    remainingDays: remainingDays(person.allowanceDays, taken),
    holidayDaysTaken: taken,
  };
}

function leaveDto(row: CompanyLeave): CompanyLeaveDto {
  return {
    id: row.id,
    personId: row.personId,
    from: isoDate(row.startsOn) ?? "",
    to: isoDate(row.endsOn) ?? "",
    kind: row.kind,
    note: row.note,
    days: leaveDays(row.startsOn, row.endsOn),
  };
}

function roundDto(row: CompanyRound): CompanyRoundDto {
  return {
    id: row.id,
    name: row.name,
    targetUsd: row.targetUsd,
    preMoneyUsd: row.preMoneyUsd,
    instrument: row.instrument,
    status: row.status,
    closeDate: isoDate(row.closeDate),
  };
}

type HistoryEntry = z.infer<typeof companyCompensationHistoryEntrySchema>;

function readHistory(stored: unknown): HistoryEntry[] {
  return Array.isArray(stored) ? (stored as HistoryEntry[]) : [];
}

async function compensationDto(
  row: CompanyCompensation,
): Promise<CompanyCompensationDto> {
  const contract = row.contractFileId
    ? await prisma.fileResource.findUnique({
        where: { id: row.contractFileId },
        select: { displayName: true },
      })
    : null;
  return {
    salary: row.salary,
    currency: row.currency,
    equity: row.equity,
    lastChangeAt: isoDate(row.lastChangeAt),
    history: readHistory(row.history),
    contractFileId: row.contractFileId,
    contractFileName: contract?.displayName ?? null,
  };
}

/** A member nothing has been written for: the account, and nothing else. */
function memberStub(account: CompanyAccount): CompanyPersonDto {
  return {
    id: null,
    name: account.name || account.email,
    image: account.image,
    roleTitle: null,
    startDate: null,
    employmentType: null,
    location: null,
    userId: account.id,
    managerId: null,
    notes: null,
    allowanceDays: null,
    remainingDays: null,
    holidayDaysTaken: 0,
  };
}

/**
 * The team: every member of the organization, with their row when one
 * exists, plus the rows of people without an account. Name order.
 */
export function mergeTeam(
  members: readonly CompanyAccount[],
  rows: readonly CompanyPerson[],
  leave: readonly Pick<
    CompanyLeave,
    "personId" | "startsOn" | "endsOn" | "kind"
  >[],
): CompanyPersonDto[] {
  const leaveOf = (row: CompanyPerson) =>
    leave.filter((entry) => entry.personId === row.id);
  const linked = new Set<string>();
  const people = members.map((account) => {
    const row = rows.find((candidate) => candidate.userId === account.id);
    if (row) linked.add(row.id);
    return row ? personDto(row, leaveOf(row), account) : memberStub(account);
  });
  for (const row of rows)
    if (!linked.has(row.id)) people.push(personDto(row, leaveOf(row)));
  return people.sort(
    (a, b) =>
      a.name.localeCompare(b.name) || (a.id ?? "").localeCompare(b.id ?? ""),
  );
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** The stored legal details of the workspace's company, for its data rooms. */
export async function workspaceCompanyLegal(
  workspaceId: string,
): Promise<DataRoomCompany | null> {
  const profile = await prisma.companyProfile.findUnique({
    where: { workspaceId },
    select: { legal: true },
  });
  return profile ? readDataRoomCompany(profile.legal) : null;
}

export async function readCompanyProfile(
  actor: CompanyActor,
): Promise<z.infer<typeof companyProfileReadSchema>> {
  if (!actor.manage) return { profile: null, source: "none" };
  const stored = await prisma.companyProfile.findUnique({
    where: { workspaceId: actor.workspaceId },
  });
  const profile = stored ? profileDto(stored) : null;
  if (profile) return { profile, source: "profile" };
  const rooms = await prisma.dataRoom.findMany({
    where: { workspaceId: actor.workspaceId },
    select: { company: true, createdAt: true },
  });
  const draft = profileFromRooms(rooms);
  return draft
    ? { profile: draft, source: "room" }
    : { profile: null, source: "none" };
}

export async function readCompany(actor: CompanyActor): Promise<CompanyDto> {
  const peopleWhere = visiblePeopleWhere(actor);
  const [profile, members, people, leave, rounds, rooms, committed] =
    await Promise.all([
      readCompanyProfile(actor),
      prisma.member.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(actor.manage ? {} : { userId: actor.userId }),
        },
        select: { user: { select: ACCOUNT_SELECT } },
      }),
      prisma.companyPerson.findMany({
        where: peopleWhere,
        orderBy: [{ name: "asc" }, { id: "asc" }],
      }),
      prisma.companyLeave.findMany({
        where: { person: peopleWhere },
        orderBy: [{ startsOn: "desc" }, { id: "asc" }],
      }),
      actor.manage
        ? prisma.companyRound.findMany({
            where: { workspaceId: actor.workspaceId },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          })
        : [],
      actor.manage
        ? prisma.dataRoom.findMany({
            where: { workspaceId: actor.workspaceId },
            select: {
              id: true,
              title: true,
              folderPath: true,
              workspaceId: true,
              sourceScope: true,
              ownerId: true,
              members: { select: { lastVisitAt: true } },
              _count: {
                select: {
                  events: {
                    where: {
                      kind: DataRoomEventKind.VIEW,
                      createdAt: { gte: new Date(Date.now() - 7 * DAY_MS) },
                    },
                  },
                  questions: { where: { answer: null } },
                },
              },
            },
            orderBy: { folderPath: "asc" },
          })
        : [],
      actor.manage && fundraisingEnabled(actor.organizationId)
        ? prisma.fundraisingProspect.findMany({
            where: {
              workspaceId: actor.workspaceId,
              stage: FundraisingStage.COMMITTED,
            },
            select: { committedUsd: true },
          })
        : null,
    ]);
  // The room's Documents folder, as the Fundraising page shows it.
  const roomFiles = await Promise.all(
    rooms.map((room) => listDataRoomFiles(room)),
  );
  return {
    access: {
      role: actor.role,
      manage: actor.manage,
      compensation: actor.compensation,
    },
    profile,
    people: mergeTeam(
      members.map((member) => member.user),
      people,
      leave,
    ),
    leave: leave.map(leaveDto),
    rounds: rounds.map(roundDto),
    committedUsd: committed ? sumCommitted(committed) : null,
    fundraisingEnabled: fundraisingEnabled(actor.organizationId),
    rooms: rooms.map((room, index) => ({
      id: room.id,
      title: dataRoomName(room),
      folderPath: room.folderPath,
      documents: (roomFiles[index] ?? [])
        .filter((file) => file.path.startsWith(`${ROOM_DOCUMENTS_FOLDER}/`))
        .sort((a, b) => a.path.localeCompare(b.path))
        .map((file) => ({
          resourceId: file.resourceId,
          name: file.name,
          path: file.path,
          sizeBytes: file.sizeBytes,
          updatedAt: file.updatedAt?.toISOString() ?? null,
        })),
      lastVisitAt:
        room.members
          .map((member) => member.lastVisitAt)
          .filter((at): at is Date => at !== null)
          .sort((a, b) => b.getTime() - a.getTime())[0]
          ?.toISOString() ?? null,
      viewsLast7Days: room._count.events,
      openQuestions: room._count.questions,
    })),
    generatedAt: new Date().toISOString(),
  };
}

async function requireVisiblePerson(
  actor: CompanyActor,
  personId: string,
): Promise<CompanyPerson> {
  const person = await prisma.companyPerson.findFirst({
    where: { id: personId, workspaceId: actor.workspaceId },
  });
  if (!person || !canSeePerson(actor, person))
    throw notFound("Person not found");
  return person;
}

/** One person with their personal details, and compensation for the owner. */
export async function readCompanyPerson(
  actor: CompanyActor,
  personId: string,
): Promise<z.infer<typeof companyPersonDetailSchema>> {
  const person = await requireVisiblePerson(actor, personId);
  const [leave, compensation, account] = await Promise.all([
    prisma.companyLeave.findMany({ where: { personId } }),
    actor.compensation
      ? prisma.companyCompensation.findUnique({ where: { personId } })
      : null,
    person.userId
      ? prisma.user.findUnique({
          where: { id: person.userId },
          select: ACCOUNT_SELECT,
        })
      : null,
  ]);
  return {
    ...personDto(person, leave, account),
    email: person.email ?? account?.email ?? null,
    phone: person.phone,
    dateOfBirth: isoDate(person.dateOfBirth),
    idNumbers: person.idNumbers,
    emergencyContact: person.emergencyContact,
    ...(actor.compensation
      ? {
          compensation: compensation
            ? await compensationDto(compensation)
            : {
                salary: null,
                currency: null,
                equity: null,
                lastChangeAt: null,
                history: [],
                contractFileId: null,
                contractFileName: null,
              },
        }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

function requireManage(actor: CompanyActor): void {
  if (!actor.manage)
    throw forbidden("Only the organization's owner and admins can do this");
}

export async function putCompanyProfile(
  actor: CompanyActor,
  input: z.infer<typeof putCompanyProfileRequestSchema>,
): Promise<CompanyProfileDto> {
  requireManage(actor);
  const data = {
    legal: jsonInput(cleanDataRoomCompany(input.legal)),
    tradingName: input.tradingName?.trim() || null,
    headcount: input.headcount ?? null,
    description: input.description?.trim() || null,
  };
  const stored = await prisma.companyProfile.upsert({
    where: { workspaceId: actor.workspaceId },
    create: { workspaceId: actor.workspaceId, ...data },
    update: data,
  });
  const profile = profileDto(stored);
  if (!profile) throw badRequest("The legal name is required");
  return profile;
}

async function requireMember(
  organizationId: string,
  userId: string,
): Promise<CompanyAccount> {
  const member = await prisma.member.findUnique({
    where: { userId_organizationId: { userId, organizationId } },
    select: { user: { select: ACCOUNT_SELECT } },
  });
  if (!member) throw badRequest("That user is not in this organization");
  return member.user;
}

/**
 * The member's row, made on this first write. A member may ask for their
 * own; the owner and admins for anyone's.
 */
export async function ensurePersonForUser(
  actor: CompanyActor,
  userId: string,
): Promise<CompanyPerson> {
  if (!actor.manage && userId !== actor.userId) requireManage(actor);
  const account = await requireMember(actor.organizationId, userId);
  return prisma.companyPerson.upsert({
    where: { workspaceId_userId: { workspaceId: actor.workspaceId, userId } },
    create: {
      workspaceId: actor.workspaceId,
      userId,
      name: account.name || account.email,
    },
    update: {},
  });
}

async function requireManager(workspaceId: string, managerId: string) {
  const manager = await prisma.companyPerson.findFirst({
    where: { id: managerId, workspaceId },
    select: { id: true },
  });
  if (!manager) throw badRequest("The manager is not on this team");
}

export async function createCompanyPerson(
  actor: CompanyActor,
  input: z.infer<typeof createCompanyPersonRequestSchema>,
): Promise<CompanyPersonDto> {
  if (input.userId) {
    const row = await ensurePersonForUser(actor, input.userId);
    return readCompanyPerson(actor, row.id);
  }
  requireManage(actor);
  if (!input.name) throw badRequest("A name is needed");
  if (input.managerId) await requireManager(actor.workspaceId, input.managerId);
  const person = await prisma.companyPerson.create({
    data: {
      workspaceId: actor.workspaceId,
      name: input.name,
      roleTitle: input.roleTitle ?? null,
      startDate: dateField(input.startDate) ?? null,
      employmentType: input.employmentType ?? null,
      location: input.location ?? null,
      managerId: input.managerId ?? null,
      notes: input.notes ?? null,
      allowanceDays: input.allowanceDays ?? null,
      email: input.email ?? null,
    },
  });
  return personDto(person, []);
}

/** Which fields a member may change on their own row. */
const SELF_EDITABLE = new Set<string>([
  "email",
  "phone",
  "dateOfBirth",
  "idNumbers",
  "emergencyContact",
]);

export async function updateCompanyPerson(
  actor: CompanyActor,
  personId: string,
  input: z.infer<typeof updateCompanyPersonRequestSchema>,
): Promise<z.infer<typeof companyPersonDetailSchema>> {
  const person = await requireVisiblePerson(actor, personId);
  const { compensation, ...fields } = input;
  const sent = Object.keys(fields).filter(
    (key) => fields[key as keyof typeof fields] !== undefined,
  );
  if (!actor.manage && sent.some((key) => !SELF_EDITABLE.has(key)))
    throw forbidden(
      "You can change your own contact and personal details only",
    );
  if (compensation !== undefined && !actor.compensation)
    throw forbidden("Only the organization's owner can change compensation");
  if (fields.userId) {
    await requireMember(actor.organizationId, fields.userId);
    const taken = await prisma.companyPerson.findFirst({
      where: { workspaceId: actor.workspaceId, userId: fields.userId },
      select: { id: true },
    });
    if (taken && taken.id !== person.id)
      throw badRequest("That member already has a row on the team");
  }
  if (fields.managerId) {
    if (fields.managerId === person.id)
      throw badRequest("A person cannot be their own manager");
    await requireManager(actor.workspaceId, fields.managerId);
  }

  await prisma.companyPerson.update({
    where: { id: person.id },
    data: {
      ...(fields.name !== undefined ? { name: fields.name } : {}),
      ...(fields.roleTitle !== undefined
        ? { roleTitle: fields.roleTitle }
        : {}),
      ...(fields.startDate !== undefined
        ? { startDate: dateField(fields.startDate) }
        : {}),
      ...(fields.employmentType !== undefined
        ? { employmentType: fields.employmentType }
        : {}),
      ...(fields.location !== undefined ? { location: fields.location } : {}),
      ...(fields.userId !== undefined ? { userId: fields.userId } : {}),
      ...(fields.managerId !== undefined
        ? { managerId: fields.managerId }
        : {}),
      ...(fields.notes !== undefined ? { notes: fields.notes } : {}),
      ...(fields.allowanceDays !== undefined
        ? { allowanceDays: fields.allowanceDays }
        : {}),
      ...(fields.email !== undefined ? { email: fields.email } : {}),
      ...(fields.phone !== undefined ? { phone: fields.phone } : {}),
      ...(fields.dateOfBirth !== undefined
        ? { dateOfBirth: dateField(fields.dateOfBirth) }
        : {}),
      ...(fields.idNumbers !== undefined
        ? { idNumbers: fields.idNumbers }
        : {}),
      ...(fields.emergencyContact !== undefined
        ? { emergencyContact: fields.emergencyContact }
        : {}),
    },
  });

  if (compensation) {
    if (compensation.contractFileId) {
      const file = await prisma.fileResource.findFirst({
        where: {
          id: compensation.contractFileId,
          workspaceId: actor.workspaceId,
        },
        select: { id: true },
      });
      if (!file)
        throw badRequest(
          "The contract must be a file in this workspace's Files",
        );
    }
    const data = {
      ...(compensation.salary !== undefined
        ? { salary: compensation.salary }
        : {}),
      ...(compensation.currency !== undefined
        ? { currency: compensation.currency }
        : {}),
      ...(compensation.equity !== undefined
        ? { equity: compensation.equity }
        : {}),
      ...(compensation.lastChangeAt !== undefined
        ? { lastChangeAt: dateField(compensation.lastChangeAt) }
        : {}),
      ...(compensation.history !== undefined
        ? { history: jsonInput(compensation.history) }
        : {}),
      ...(compensation.contractFileId !== undefined
        ? { contractFileId: compensation.contractFileId }
        : {}),
    };
    await prisma.companyCompensation.upsert({
      where: { personId: person.id },
      create: { personId: person.id, ...data },
      update: data,
    });
  }
  return readCompanyPerson(actor, person.id);
}

export async function deleteCompanyPerson(
  actor: CompanyActor,
  personId: string,
): Promise<void> {
  requireManage(actor);
  const person = await prisma.companyPerson.findFirst({
    where: { id: personId, workspaceId: actor.workspaceId },
    select: { userId: true },
  });
  if (!person) throw notFound("Person not found");
  if (person.userId) {
    const member = await prisma.member.findUnique({
      where: {
        userId_organizationId: {
          userId: person.userId,
          organizationId: actor.organizationId,
        },
      },
      select: { id: true },
    });
    if (member)
      throw badRequest("A member leaves the team by leaving the organization");
  }
  await prisma.companyPerson.delete({ where: { id: personId } });
}

export async function createCompanyLeave(
  actor: CompanyActor,
  input: z.infer<typeof createCompanyLeaveRequestSchema>,
): Promise<CompanyLeaveDto> {
  const person = input.personId
    ? await requireVisiblePerson(actor, input.personId)
    : await ensurePersonForUser(actor, input.userId ?? "");
  const startsOn = dateInput(input.from);
  const endsOn = dateInput(input.to);
  if (endsOn < startsOn) throw badRequest("The end is before the start");
  const row = await prisma.companyLeave.create({
    data: {
      workspaceId: actor.workspaceId,
      personId: person.id,
      startsOn,
      endsOn,
      kind: input.kind,
      note: input.note ?? null,
    },
  });
  return leaveDto(row);
}

export async function deleteCompanyLeave(
  actor: CompanyActor,
  leaveId: string,
): Promise<void> {
  const { count } = await prisma.companyLeave.deleteMany({
    where: { id: leaveId, person: visiblePeopleWhere(actor) },
  });
  if (count === 0) throw notFound("Leave not found");
}

/** The visible leave as CSV: person, from, to, kind, days, note. */
export async function exportCompanyLeaveCsv(
  actor: CompanyActor,
): Promise<string> {
  const rows = await prisma.companyLeave.findMany({
    where: { person: visiblePeopleWhere(actor) },
    include: { person: { select: { name: true } } },
    orderBy: [{ startsOn: "asc" }, { id: "asc" }],
  });
  const field = (value: string) =>
    /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  const label = (value: string) =>
    /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  const lines = [
    ["Person", "From", "To", "Kind", "Days", "Note"],
    ...rows.map((row) => [
      label(row.person.name),
      isoDate(row.startsOn) ?? "",
      isoDate(row.endsOn) ?? "",
      row.kind,
      String(leaveDays(row.startsOn, row.endsOn)),
      label(row.note ?? ""),
    ]),
  ];
  return lines.map((line) => `${line.map(field).join(",")}\r\n`).join("");
}

export async function createCompanyRound(
  actor: CompanyActor,
  input: z.infer<typeof createCompanyRoundRequestSchema>,
): Promise<CompanyRoundDto> {
  requireManage(actor);
  const row = await prisma.companyRound.create({
    data: {
      workspaceId: actor.workspaceId,
      name: input.name,
      targetUsd: input.targetUsd ?? null,
      preMoneyUsd: input.preMoneyUsd ?? null,
      instrument: input.instrument ?? null,
      status: input.status ?? "PLANNED",
      closeDate: dateField(input.closeDate) ?? null,
    },
  });
  return roundDto(row);
}

export async function updateCompanyRound(
  actor: CompanyActor,
  roundId: string,
  input: z.infer<typeof updateCompanyRoundRequestSchema>,
): Promise<CompanyRoundDto> {
  requireManage(actor);
  const { count } = await prisma.companyRound.updateMany({
    where: { id: roundId, workspaceId: actor.workspaceId },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.targetUsd !== undefined ? { targetUsd: input.targetUsd } : {}),
      ...(input.preMoneyUsd !== undefined
        ? { preMoneyUsd: input.preMoneyUsd }
        : {}),
      ...(input.instrument !== undefined
        ? { instrument: input.instrument }
        : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.closeDate !== undefined
        ? { closeDate: dateField(input.closeDate) }
        : {}),
    },
  });
  if (count === 0) throw notFound("Round not found");
  const row = await prisma.companyRound.findUniqueOrThrow({
    where: { id: roundId },
  });
  return roundDto(row);
}

export async function deleteCompanyRound(
  actor: CompanyActor,
  roundId: string,
): Promise<void> {
  requireManage(actor);
  const { count } = await prisma.companyRound.deleteMany({
    where: { id: roundId, workspaceId: actor.workspaceId },
  });
  if (count === 0) throw notFound("Round not found");
}
