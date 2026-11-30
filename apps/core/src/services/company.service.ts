/**
 * The Company tab: a workspace's profile, team, holidays, round and documents
 * (docs/adr/0088-company-tab.md). Who sees what is decided here and nowhere
 * else: the owner sees everything, admins everything but compensation, a
 * member their own row and holidays.
 */
import type { z } from "@hono/zod-openapi";
import {
  type CompanyCompensation,
  type CompanyDocument,
  type CompanyLeave,
  type CompanyPerson,
  type CompanyProfile,
  type CompanyRound,
  DataRoomEventKind,
  FileSourceScope,
  FundraisingStage,
  MemberRole,
  type Prisma,
} from "@sokosumi/database";
import { badRequest, forbidden, notFound } from "@/helpers/error";
import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import { driveDel, drivePut, driveRead } from "@/lib/drive-blob";
import {
  type AuthenticationContext,
  requireOwnerUserContext,
} from "@/middleware/auth";
import type { WorkspaceContext } from "@/middleware/workspace";
import type {
  CompanyCompensationDto,
  CompanyDocumentDto,
  CompanyDto,
  CompanyLeaveDto,
  CompanyPersonDto,
  CompanyProfileDto,
  CompanyRole,
  CompanyRoundDto,
  companyCompensationHistoryEntrySchema,
  companyPersonDetailSchema,
  companyProfileReadSchema,
  createCompanyDocumentRequestSchema,
  createCompanyLeaveRequestSchema,
  createCompanyPersonRequestSchema,
  createCompanyRoundRequestSchema,
  putCompanyProfileRequestSchema,
  updateCompanyDocumentRequestSchema,
  updateCompanyPersonRequestSchema,
  updateCompanyRoundRequestSchema,
} from "@/schemas/company.schema";
import {
  cleanDataRoomCompany,
  type DataRoomCompany,
  readDataRoomCompany,
} from "@/schemas/data-room-company.schema";
import { dataRoomName } from "@/services/data-room-email.service";
import { dataRoomPrefix } from "@/services/data-room-files.service";
import {
  adoptDriveUploadResource,
  tombstoneDriveUploadResource,
} from "@/services/file-catalog.service";
import { fundraisingEnabled } from "@/services/fundraising.service";

/** The folder in a data room that shared documents are copied to. */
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

/**
 * The leave rows a user may see in a workspace, without the actor resolved:
 * all of them for the organization's owner or an admin, their own otherwise.
 * The Calendar reads with this.
 */
export function leaveVisibleToUserWhere(
  workspaceId: string,
  userId: string,
): Prisma.CompanyLeaveWhereInput {
  return {
    workspaceId,
    OR: [
      { person: { userId } },
      {
        workspace: {
          organization: {
            members: {
              some: {
                userId,
                role: { in: [MemberRole.OWNER, MemberRole.ADMIN] },
              },
            },
          },
        },
      },
    ],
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
  year = new Date().getUTCFullYear(),
): CompanyPersonDto {
  const taken = holidayDaysTaken(leave, year);
  return {
    id: person.id,
    name: person.name,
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

function documentDto(
  row: CompanyDocument,
  fileNames: ReadonlyMap<string, string>,
): CompanyDocumentDto {
  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    fileId: row.fileId,
    fileName: row.fileId ? (fileNames.get(row.fileId) ?? null) : null,
    url: row.url,
    dataRoomId: row.dataRoomId,
    sharedPath: row.sharedPath,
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

/** The display names of the workspace's files among `fileIds`. */
async function fileNamesOf(
  workspaceId: string,
  fileIds: readonly (string | null)[],
): Promise<Map<string, string>> {
  const ids = fileIds.filter((id): id is string => id !== null);
  if (ids.length === 0) return new Map();
  const files = await prisma.fileResource.findMany({
    where: { id: { in: ids }, workspaceId },
    select: { id: true, displayName: true },
  });
  return new Map(files.map((file) => [file.id, file.displayName]));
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
  const [profile, people, leave, rounds, documents, rooms, committed] =
    await Promise.all([
      readCompanyProfile(actor),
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
        ? prisma.companyDocument.findMany({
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
  const fileNames = await fileNamesOf(
    actor.workspaceId,
    documents.map((document) => document.fileId),
  );
  return {
    access: {
      role: actor.role,
      manage: actor.manage,
      compensation: actor.compensation,
    },
    profile,
    people: people.map((person) =>
      personDto(
        person,
        leave.filter((row) => row.personId === person.id),
      ),
    ),
    leave: leave.map(leaveDto),
    rounds: rounds.map(roundDto),
    documents: documents.map((document) => documentDto(document, fileNames)),
    committedUsd: committed ? sumCommitted(committed) : null,
    fundraisingEnabled: fundraisingEnabled(actor.organizationId),
    rooms: rooms.map((room) => ({
      id: room.id,
      title: dataRoomName(room),
      folderPath: room.folderPath,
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
  const [leave, compensation] = await Promise.all([
    prisma.companyLeave.findMany({ where: { personId } }),
    actor.compensation
      ? prisma.companyCompensation.findUnique({ where: { personId } })
      : null,
  ]);
  return {
    ...personDto(person, leave),
    email: person.email,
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

async function requireMember(organizationId: string, userId: string) {
  const member = await prisma.member.findUnique({
    where: { userId_organizationId: { userId, organizationId } },
    select: { id: true },
  });
  if (!member) throw badRequest("That user is not in this organization");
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
  requireManage(actor);
  if (input.userId) await requireMember(actor.organizationId, input.userId);
  if (input.managerId) await requireManager(actor.workspaceId, input.managerId);
  const person = await prisma.companyPerson.create({
    data: {
      workspaceId: actor.workspaceId,
      name: input.name,
      roleTitle: input.roleTitle ?? null,
      startDate: dateField(input.startDate) ?? null,
      employmentType: input.employmentType ?? null,
      location: input.location ?? null,
      userId: input.userId ?? null,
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
  if (fields.userId) await requireMember(actor.organizationId, fields.userId);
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
  const { count } = await prisma.companyPerson.deleteMany({
    where: { id: personId, workspaceId: actor.workspaceId },
  });
  if (count === 0) throw notFound("Person not found");
}

export async function createCompanyLeave(
  actor: CompanyActor,
  input: z.infer<typeof createCompanyLeaveRequestSchema>,
): Promise<CompanyLeaveDto> {
  const person = await requireVisiblePerson(actor, input.personId);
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

async function requireWorkspaceFile(workspaceId: string, fileId: string) {
  const file = await prisma.fileResource.findFirst({
    where: { id: fileId, workspaceId },
    select: { id: true, sourceId: true, displayName: true, mimeType: true },
  });
  if (!file) throw badRequest("The file must be in this workspace's Files");
  return file;
}

async function requireWorkspaceRoom(workspaceId: string, roomId: string) {
  const room = await prisma.dataRoom.findFirst({
    where: { id: roomId, workspaceId },
  });
  if (!room) throw badRequest("The data room is not in this workspace");
  return room;
}

/**
 * Copies the document's file into the room's Documents folder, so viewers
 * see it with the room's other files. The copy is a Drive file of the room's
 * store, with its own catalog entry; the original stays where it was.
 */
async function copyFileIntoRoom(
  workspaceId: string,
  fileId: string,
  roomId: string,
): Promise<string> {
  const [file, room] = await Promise.all([
    requireWorkspaceFile(workspaceId, fileId),
    requireWorkspaceRoom(workspaceId, roomId),
  ]);
  const source = await driveRead(file.sourceId);
  if (!source) throw notFound("The file's bytes are gone from Files");
  const relativePath = `${ROOM_DOCUMENTS_FOLDER}/${file.displayName}`;
  const pathname = `${dataRoomPrefix(room)}${relativePath}`;
  const put = await drivePut(pathname, source.stream, {
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: source.contentType,
  });
  await adoptDriveUploadResource({
    key: {
      workspaceId,
      scope:
        room.sourceScope === FileSourceScope.USER ? "user" : "organization",
      ownerId: room.ownerId,
      pathname: put.pathname,
    },
    displayName: file.displayName,
    mimeType: file.mimeType,
    sizeBytes: source.size,
    uploadedAt: new Date(),
  });
  return relativePath;
}

/** Takes a shared copy out of its room again. */
async function removeFileFromRoom(
  workspaceId: string,
  roomId: string,
  sharedPath: string,
): Promise<void> {
  const room = await prisma.dataRoom.findFirst({ where: { id: roomId } });
  if (!room) return;
  const pathname = `${dataRoomPrefix(room)}${sharedPath}`;
  await driveDel([pathname]);
  await tombstoneDriveUploadResource({
    workspaceId,
    scope: room.sourceScope === FileSourceScope.USER ? "user" : "organization",
    pathname,
  });
}

export async function createCompanyDocument(
  actor: CompanyActor,
  input: z.infer<typeof createCompanyDocumentRequestSchema>,
): Promise<CompanyDocumentDto> {
  requireManage(actor);
  if (!input.fileId && !input.url)
    throw badRequest("A document is a file or a link");
  if (input.fileId) await requireWorkspaceFile(actor.workspaceId, input.fileId);
  const sharedPath =
    input.dataRoomId && input.fileId
      ? await copyFileIntoRoom(
          actor.workspaceId,
          input.fileId,
          input.dataRoomId,
        )
      : null;
  if (input.dataRoomId && !input.fileId)
    await requireWorkspaceRoom(actor.workspaceId, input.dataRoomId);
  const row = await prisma.companyDocument.create({
    data: {
      workspaceId: actor.workspaceId,
      title: input.title,
      kind: input.kind ?? "OTHER",
      fileId: input.fileId ?? null,
      url: input.url ?? null,
      dataRoomId: input.dataRoomId ?? null,
      sharedPath,
    },
  });
  return documentDto(row, await fileNamesOf(actor.workspaceId, [row.fileId]));
}

export async function updateCompanyDocument(
  actor: CompanyActor,
  documentId: string,
  input: z.infer<typeof updateCompanyDocumentRequestSchema>,
): Promise<CompanyDocumentDto> {
  requireManage(actor);
  const current = await prisma.companyDocument.findFirst({
    where: { id: documentId, workspaceId: actor.workspaceId },
  });
  if (!current) throw notFound("Document not found");
  const fileId = input.fileId === undefined ? current.fileId : input.fileId;
  const roomId =
    input.dataRoomId === undefined ? current.dataRoomId : input.dataRoomId;
  if (input.fileId) await requireWorkspaceFile(actor.workspaceId, input.fileId);

  // The copy in the room follows the file and the room: a change to either
  // takes the old copy out and puts a new one in.
  const roomChanged = roomId !== current.dataRoomId;
  const fileChanged = fileId !== current.fileId;
  let sharedPath = current.sharedPath;
  if (
    (roomChanged || fileChanged) &&
    current.dataRoomId &&
    current.sharedPath
  ) {
    await removeFileFromRoom(
      actor.workspaceId,
      current.dataRoomId,
      current.sharedPath,
    );
    sharedPath = null;
  }
  if ((roomChanged || fileChanged) && roomId && fileId) {
    sharedPath = await copyFileIntoRoom(actor.workspaceId, fileId, roomId);
  } else if (roomChanged && roomId) {
    await requireWorkspaceRoom(actor.workspaceId, roomId);
  }

  const row = await prisma.companyDocument.update({
    where: { id: current.id },
    data: {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      ...(input.url !== undefined ? { url: input.url } : {}),
      fileId,
      dataRoomId: roomId,
      sharedPath,
    },
  });
  return documentDto(row, await fileNamesOf(actor.workspaceId, [row.fileId]));
}

export async function deleteCompanyDocument(
  actor: CompanyActor,
  documentId: string,
): Promise<void> {
  requireManage(actor);
  const current = await prisma.companyDocument.findFirst({
    where: { id: documentId, workspaceId: actor.workspaceId },
  });
  if (!current) throw notFound("Document not found");
  if (current.dataRoomId && current.sharedPath)
    await removeFileFromRoom(
      actor.workspaceId,
      current.dataRoomId,
      current.sharedPath,
    );
  await prisma.companyDocument.delete({ where: { id: current.id } });
}
