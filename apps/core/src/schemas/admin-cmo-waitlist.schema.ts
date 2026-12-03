import { z } from "@hono/zod-openapi";
import { dateTimeSchema } from "@/helpers/datetime";

export const ADMIN_CMO_WAITLIST_STATUSES = [
  "waitlist",
  "vip_invited",
  "registered",
  "archived",
] as const;

export const adminCmoWaitlistStatusSchema = z
  .enum(ADMIN_CMO_WAITLIST_STATUSES)
  .openapi("AdminCmoWaitlistStatus");

export type AdminCmoWaitlistStatus = z.infer<
  typeof adminCmoWaitlistStatusSchema
>;

export const adminCmoWaitlistEntrySchema = z
  .object({
    id: z.uuid(),
    email: z.string(),
    name: z.string().nullable(),
    website: z.string().nullable(),
    status: adminCmoWaitlistStatusSchema,
    position: z.int().nullable(),
    referralCode: z.string().nullable(),
    referredBy: z.string().nullable(),
    referralCount: z.int(),
    cusoCard: z.string().nullable(),
    sharedOnX: z.boolean(),
    bonusSpots: z.int(),
    totalBoost: z.int(),
    vipToken: z.string().nullable(),
    vipInviteUrl: z.string().nullable(),
    referralUrl: z.string().nullable(),
    invitedBy: z.string().nullable(),
    inviterRole: z.string().nullable(),
    inviterAvatar: z.string().nullable(),
    vipNote: z.string().nullable(),
    claimedUserId: z.string().nullable(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("AdminCmoWaitlistEntry");

export type AdminCmoWaitlistEntry = z.infer<typeof adminCmoWaitlistEntrySchema>;

export const adminCmoWaitlistSummarySchema = z
  .object({
    total: z.int(),
    waitlistCount: z.int(),
    vipInvitedCount: z.int(),
    registeredCount: z.int(),
    totalReferrals: z.int(),
    cardsDrawnCount: z.int(),
    xSharedCount: z.int(),
  })
  .openapi("AdminCmoWaitlistSummary");

export const adminCmoWaitlistListSchema = z
  .object({
    tableId: z.uuid(),
    summary: adminCmoWaitlistSummarySchema,
    entries: z.array(adminCmoWaitlistEntrySchema),
  })
  .openapi("AdminCmoWaitlistList");

export type AdminCmoWaitlistList = z.infer<typeof adminCmoWaitlistListSchema>;

export const createAdminCmoWaitlistEntryRequestSchema = z
  .object({
    email: z.email().max(320).optional(),
    name: z.string().trim().max(120).optional(),
    website: z.string().trim().max(2048).optional(),
    status: z
      .enum(["waitlist", "vip_invited", "registered"])
      .default("waitlist"),
    bonusSpots: z.int().min(0).max(10000).default(0),
    invitedBy: z.string().trim().max(120).optional(),
    inviterRole: z.string().trim().max(120).optional(),
    inviterAvatar: z.string().trim().max(2048).optional(),
    vipNote: z.string().trim().max(500).optional(),
  })
  .refine(
    (data) =>
      data.status === "vip_invited" ||
      Boolean(data.email && data.email.trim().length > 0),
    {
      message: "Email is required for waitlist and registered entries",
      path: ["email"],
    },
  )
  .openapi("CreateAdminCmoWaitlistEntryRequest");

export const updateAdminCmoWaitlistEntryRequestSchema = z
  .object({
    name: z.string().trim().max(120).nullable().optional(),
    website: z.string().trim().max(2048).nullable().optional(),
    status: adminCmoWaitlistStatusSchema.optional(),
    bonusSpots: z.int().min(0).max(10000).optional(),
    invitedBy: z.string().trim().max(120).nullable().optional(),
    inviterRole: z.string().trim().max(120).nullable().optional(),
    inviterAvatar: z.string().trim().max(2048).nullable().optional(),
    vipNote: z.string().trim().max(500).nullable().optional(),
    generateVipToken: z.boolean().optional(),
  })
  .openapi("UpdateAdminCmoWaitlistEntryRequest");
