import { z } from "@hono/zod-openapi";
import { dateTimeSchema } from "@/helpers/datetime";
import { dataRoomCompanySchema } from "@/schemas/data-room-company.schema";

const text = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) => z.union([text(max), z.null()]).optional();
// A plain string, not `z.iso.date()`: the generated client would turn a
// date-only value into a Date at UTC midnight and shift it a day in the west.
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .openapi({ example: "2026-01-31" });
const optionalDate = z.union([date, z.null()]).optional();
const optionalInt = z.union([z.int().min(0), z.null()]).optional();
const uuid = z.uuid();

export const COMPANY_ROLES = ["owner", "admin", "member"] as const;
export type CompanyRole = (typeof COMPANY_ROLES)[number];

/** What the caller may do on the Company tab. */
export const companyAccessSchema = z
  .object({
    role: z.enum(COMPANY_ROLES),
    /** Everything but compensation: the owner and admins. */
    manage: z.boolean(),
    /** Compensation: the owner only. */
    compensation: z.boolean(),
  })
  .openapi("CompanyAccess");

const profileFields = {
  /** Legal details, in the shape the data rooms show. */
  legal: dataRoomCompanySchema,
  tradingName: optionalText(200),
  headcount: optionalInt,
  description: optionalText(2_000),
};

export const companyProfileSchema = z
  .object(profileFields)
  .openapi("CompanyProfile");
export type CompanyProfileDto = z.infer<typeof companyProfileSchema>;

export const companyProfileReadSchema = z
  .object({
    /** The stored profile, or a draft from the newest data room's company; null when neither exists. */
    profile: z.union([companyProfileSchema, z.null()]),
    source: z.enum(["profile", "room", "none"]).openapi({
      description:
        "profile: stored. room: a draft copied from the newest data room, not stored until saved. none: nothing yet.",
    }),
  })
  .openapi("CompanyProfileRead");

/** `GET /company/profile`: the profile read, and whether the caller may edit it. */
export const companyProfileAccessSchema = companyProfileReadSchema
  .extend({
    /** Owner or admin: may read and edit the profile. A member always gets `source: none`. */
    manage: z.boolean(),
  })
  .openapi("CompanyProfileAccess");

export const putCompanyProfileRequestSchema = z
  .object(profileFields)
  .openapi("PutCompanyProfileRequest");

export const COMPANY_LEAVE_KINDS = ["HOLIDAY", "SICK", "OTHER"] as const;
export const companyLeaveKindSchema = z
  .enum(COMPANY_LEAVE_KINDS)
  .openapi("CompanyLeaveKind");

const personFields = {
  /** From the account for a member; typed for someone without one. */
  name: text(200).min(1),
  roleTitle: optionalText(200),
  startDate: optionalDate,
  employmentType: optionalText(100),
  location: optionalText(200),
  /** The Sokosumi account of this person, an organization member; lets them see their own row. */
  userId: z.union([z.string().min(1), z.null()]).optional(),
  managerId: z.union([uuid, z.null()]).optional(),
  notes: optionalText(5_000),
  /** Holiday days a year. */
  allowanceDays: optionalInt,
};

/** Contact and personal details: the owner, admins and the person themselves. */
const personalFields = {
  email: optionalText(320),
  phone: optionalText(50),
  dateOfBirth: optionalDate,
  idNumbers: optionalText(1_000),
  emergencyContact: optionalText(1_000),
};

export const companyPersonSchema = z
  .object({
    /** Null for a member nothing has been written for yet; the first write makes the row. */
    id: z.union([uuid, z.null()]),
    ...personFields,
    /** The account's picture, for a member. */
    image: z.union([z.string(), z.null()]),
    /** Holiday days left this year; null without an allowance. */
    remainingDays: z.union([z.int(), z.null()]),
    /** Holiday days taken this year. */
    holidayDaysTaken: z.int(),
  })
  .required()
  .openapi("CompanyPerson");
export type CompanyPersonDto = z.infer<typeof companyPersonSchema>;

export const companyCompensationHistoryEntrySchema = z
  .object({
    at: date,
    salary: z.union([z.int().min(0), z.null()]),
    currency: z.union([text(10), z.null()]),
    equity: z.union([text(200), z.null()]),
    note: z.union([text(500), z.null()]),
  })
  .openapi("CompanyCompensationHistoryEntry");

export const companyCompensationSchema = z
  .object({
    /** In whole units of `currency`. */
    salary: z.union([z.int().min(0), z.null()]),
    currency: z.union([text(10), z.null()]),
    equity: z.union([text(200), z.null()]),
    lastChangeAt: z.union([date, z.null()]),
    /** Earlier terms, newest first. */
    history: z.array(companyCompensationHistoryEntrySchema),
    /** The signed contract in Files. */
    contractFileId: z.union([uuid, z.null()]),
    contractFileName: z.union([z.string(), z.null()]),
  })
  .openapi("CompanyCompensation");
export type CompanyCompensationDto = z.infer<typeof companyCompensationSchema>;

export const companyPersonDetailSchema = companyPersonSchema
  .extend(personalFields)
  .required()
  .extend({
    /** Present for the owner only. */
    compensation: companyCompensationSchema.optional(),
  })
  .openapi("CompanyPersonDetail");

/**
 * With `userId`: the member's row, made if missing, nothing else written.
 * Without: someone without a Sokosumi account, `name` required.
 */
export const createCompanyPersonRequestSchema = z
  .object({
    ...personFields,
    name: personFields.name.optional(),
    email: personalFields.email,
  })
  .refine((input) => input.userId || input.name, {
    message: "A name or a userId is needed",
    path: ["name"],
  })
  .openapi("CreateCompanyPersonRequest");

export const updateCompanyPersonRequestSchema = z
  .object(personFields)
  .partial()
  .extend({
    ...personalFields,
    /** Owner only; a member of the team may not send it. */
    compensation: companyCompensationSchema
      .omit({ contractFileName: true })
      .partial()
      .optional(),
  })
  .openapi("UpdateCompanyPersonRequest");

export const companyLeaveSchema = z
  .object({
    id: uuid,
    personId: uuid,
    from: date,
    to: date,
    kind: companyLeaveKindSchema,
    note: z.union([z.string(), z.null()]),
    /** Weekdays from `from` to `to`, inclusive. */
    days: z.int(),
  })
  .openapi("CompanyLeave");
export type CompanyLeaveDto = z.infer<typeof companyLeaveSchema>;

export const createCompanyLeaveRequestSchema = z
  .object({
    /** The person's row; or `userId` for a member whose row does not exist yet. */
    personId: uuid.optional(),
    userId: z.string().min(1).optional(),
    from: date,
    to: date,
    kind: companyLeaveKindSchema.default("HOLIDAY"),
    note: optionalText(500),
  })
  .refine((input) => input.personId || input.userId, {
    message: "A personId or a userId is needed",
    path: ["personId"],
  })
  .openapi("CreateCompanyLeaveRequest");

export const COMPANY_ROUND_STATUSES = ["PLANNED", "OPEN", "CLOSED"] as const;
export const companyRoundStatusSchema = z
  .enum(COMPANY_ROUND_STATUSES)
  .openapi("CompanyRoundStatus");

const roundFields = {
  name: text(200).min(1),
  targetUsd: optionalInt,
  preMoneyUsd: optionalInt,
  instrument: optionalText(100),
  status: companyRoundStatusSchema.optional(),
  closeDate: optionalDate,
};

export const companyRoundSchema = z
  .object({ id: uuid, ...roundFields, status: companyRoundStatusSchema })
  .required()
  .openapi("CompanyRound");
export type CompanyRoundDto = z.infer<typeof companyRoundSchema>;

export const createCompanyRoundRequestSchema = z
  .object(roundFields)
  .openapi("CreateCompanyRoundRequest");
export const updateCompanyRoundRequestSchema = z
  .object({ ...roundFields, name: roundFields.name.optional() })
  .openapi("UpdateCompanyRoundRequest");

/** The Company tab in one read, cut to what the caller may see. */
export const companySchema = z
  .object({
    access: companyAccessSchema,
    profile: companyProfileReadSchema,
    people: z.array(companyPersonSchema),
    leave: z.array(companyLeaveSchema),
    rounds: z.array(companyRoundSchema),
    /** Sum of what investors committed on the Fundraising board; null when the organization has no Fundraising. */
    committedUsd: z.union([z.int(), z.null()]),
    fundraisingEnabled: z.boolean(),
    /** The workspace's data rooms, with what happened in them lately and what their Documents folder holds. */
    rooms: z.array(
      z.object({
        id: uuid,
        title: z.string(),
        folderPath: z.string(),
        lastVisitAt: z.union([dateTimeSchema, z.null()]),
        viewsLast7Days: z.int(),
        /** Questions from viewers without an answer yet. */
        openQuestions: z.int(),
        /** The files in the room's Documents folder, as the room numbers them. */
        documents: z.array(
          z.object({
            resourceId: z.union([z.string(), z.null()]),
            name: z.string(),
            path: z.string(),
            sizeBytes: z.union([z.int(), z.null()]),
            updatedAt: z.union([dateTimeSchema, z.null()]),
          }),
        ),
      }),
    ),
    generatedAt: dateTimeSchema,
  })
  .openapi("Company");
export type CompanyDto = z.infer<typeof companySchema>;
