import { createHmac, hkdfSync, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "@hono/zod-openapi";
import { ZernioApiError, zernioRequest } from "@/clients/zernio.client";
import { getEnv } from "@/config/env";
import { CmoConflictError } from "./cmo-cuso.service";

const contentType = z.enum(["application/pdf", "image/jpeg", "image/png"]);
const contactEmail = z.email().max(254);
const documentToken = z.string().min(1).max(1024);
const registeredAddress = z.string().trim().min(10).max(500).optional();
const needs = z.array(z.enum(["representative_id", "registration_document"]));

export const enrollmentActionSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("refresh") }),
  z.strictObject({ action: z.literal("open") }),
  z.strictObject({ action: z.literal("resend") }),
  z.strictObject({ action: z.literal("email"), contactEmail }),
  z.strictObject({
    action: z.literal("verify"),
    code: z.string().regex(/^\d{6}$/),
  }),
  z.strictObject({ action: z.literal("upload"), contentType }),
  z
    .strictObject({
      action: z.literal("apply"),
      entityType: z.enum(["business", "individual"]),
      legalName: z.string().trim().min(2).max(200),
      country: z.string().regex(/^[A-Z]{2}$/),
      industry: z.enum([
        "ecommerce",
        "software",
        "agency",
        "professional_services",
        "education",
        "hospitality",
        "local_services",
        "media",
        "real_estate",
        "nonprofit",
        "other",
      ]),
      vatId: z.string().trim().min(4).max(40).optional(),
      contactName: z.string().trim().min(2).max(120),
      contactEmail,
      registeredAddress,
      registrationDocument: documentToken.optional(),
      taxCertificate: documentToken.optional(),
      acceptFee: z.literal(true),
    })
    .refine(
      (input) =>
        input.entityType === "individual"
          ? !input.registrationDocument && !input.taxCertificate
          : !!input.vatId && (input.country !== "US" || !!input.taxCertificate),
      "Businesses need a tax ID and US businesses need their EIN letter. Individuals apply without documents.",
    ),
  z.strictObject({
    action: z.literal("answer"),
    question: z.string().min(1).max(128),
    note: z.string().trim().min(2).max(2000),
    documents: z.array(documentToken).max(3).optional(),
  }),
  z
    .strictObject({
      action: z.literal("documents"),
      registeredAddress,
      registrationDocument: documentToken.optional(),
      representativeId: documentToken.optional(),
    })
    .refine(
      (input) =>
        !!(
          input.registeredAddress ||
          input.registrationDocument ||
          input.representativeId
        ),
      "Include a document or registered address.",
    ),
]);

const uploadUrl = z.url({ protocol: /^https$/ });
const verificationUrl = uploadUrl.refine((value) => {
  const url = new URL(value);
  return (
    url.hostname.endsWith(".google.com") &&
    !url.username &&
    !url.password &&
    !url.port
  );
});

export const enrollmentStateSchema = z.object({
  status: z.enum([
    "new",
    "email",
    "pending",
    "info",
    "rejected",
    "approved",
    "capacity",
    "provisioning",
    "documents",
    "google",
    "ready",
    "paused",
    "closed",
    "failed",
    "upload",
  ]),
  message: z.string().optional(),
  budgetPaused: z.boolean().optional(),
  question: z.string().optional(),
  email: z.string().optional(),
  deadline: z.string().optional(),
  link: verificationUrl.optional(),
  needs: needs.optional(),
  upload: z
    .object({
      url: uploadUrl,
      token: documentToken,
      maxBytes: z.number().int().positive(),
    })
    .optional(),
});

type Action = z.infer<typeof enrollmentActionSchema>;
type State = z.infer<typeof enrollmentStateSchema>;

interface EnrollmentContext {
  projectId: string;
  profileId: string;
  timeZone: string;
  website: string | null;
  enrollmentId?: string | null;
  managedAccountId?: string | null;
  save: (ids: {
    enrollmentId: string;
    managedAccountId?: string;
    accountId?: string;
    adAccountId?: string;
    platformAdAccountId?: string;
  }) => Promise<void>;
}

const id = z.string().min(1);
const businessSchema = z.object({
  id,
  profileId: id.nullable(),
  status: z.enum([
    "awaiting_email_verification",
    "pending",
    "approved",
    "rejected",
  ]),
  feeBps: z.number().int(),
  currency: z.string(),
  contactEmail: z.string(),
  contactEmailVerificationSentAt: z.string().nullable(),
  contactEmailVerificationExpiresAt: z.string().nullable(),
  decisionReason: z.string().nullable(),
  infoRequest: z
    .object({
      id: id.nullable(),
      request: z.string(),
      requestedAt: z.string().nullable(),
      answer: z.string().nullable(),
      answeredAt: z.string().nullable(),
    })
    .nullable(),
});
type Business = z.infer<typeof businessSchema>;

const verificationSchema = z.object({
  managedAdAccountId: id,
  enrollmentId: id.nullable(),
  display: z.enum(["handled", "verify_with_google", "documents_needed"]),
  stage: z.enum(["not_asked", "in_progress", "verified"]).optional(),
  verified: z.boolean().optional(),
  platformAdAccountId: id.nullish(),
  link: z.string().optional(),
  needs: needs.optional(),
  deadline: z.string().nullish(),
});
type Verification = z.infer<typeof verificationSchema>;

export const managedAccountSchema = z.object({
  id,
  enrollmentId: id.nullable(),
  profileId: id.nullable(),
  platform: id,
  state: z.enum([
    "requested",
    "open",
    "failed",
    "paused",
    "suspended",
    "settling",
    "closed",
  ]),
  status: id,
  waitingFor: z.string().nullable(),
  accountId: id.nullable(),
  platformAdAccountId: id.nullable(),
});
type ManagedAccount = z.infer<typeof managedAccountSchema>;

const businesses = "/ads/managed-businesses";
const accounts = "/ads/managed-ad-accounts";
const pagination = z.object({ hasMore: z.boolean() });

function requireMatch(condition: unknown): asserts condition {
  if (!condition)
    throw new CmoConflictError(
      "Could not confirm the advertising account for this project. Contact support.",
    );
}

function checkTerms(record: { feeBps: number; currency: string }) {
  if (record.feeBps !== 0 || record.currency !== "USD") {
    throw new CmoConflictError(
      "The advertising fees or currency have changed. Contact support before continuing.",
    );
  }
}

function signature(ctx: EnrollmentContext, purpose: string, value: unknown) {
  const key = hkdfSync(
    "sha256",
    getEnv().BETTER_AUTH_SECRET,
    "sokosumi",
    "cmo-managed-enrollment-v1",
    32,
  );
  return createHmac("sha256", Buffer.from(key))
    .update(JSON.stringify([ctx.projectId, ctx.profileId, purpose, value]))
    .digest("base64url");
}

// Zernio scopes document keys to our whole workspace. Only redeem one issued
// for this project and profile, even if a customer knows somebody else's key.
function documentKey(ctx: EnrollmentContext, token?: string) {
  if (token === undefined) return undefined;
  const [expires, key, mac, extra] = token.split(".");
  const expected = Buffer.from(signature(ctx, "document", [expires, key]));
  const actual = Buffer.from(mac ?? "");
  if (
    !key ||
    extra !== undefined ||
    expected.length !== actual.length ||
    !timingSafeEqual(expected, actual) ||
    !(Number(expires) > Date.now())
  ) {
    throw new CmoConflictError(
      "This document is invalid or expired. Upload it again.",
    );
  }
  return Buffer.from(key, "base64url").toString("utf8");
}

async function upload(
  ctx: EnrollmentContext,
  type: z.infer<typeof contentType>,
): Promise<State> {
  const result = z
    .object({
      uploadUrl,
      contentType,
      documentKey: z.string().min(1).max(200),
      expiresIn: z.number().int().positive(),
      maxBytes: z.number().int().positive(),
    })
    .parse(
      await zernioRequest("/ads/managed-document-uploads", {
        method: "POST",
        idempotencyKey: randomUUID(),
        body: { contentType: type },
      }),
    );
  requireMatch(result.contentType === type);
  const expires = String(Date.now() + Math.min(result.expiresIn, 900) * 1000);
  const key = Buffer.from(result.documentKey).toString("base64url");
  const token = [expires, key, signature(ctx, "document", [expires, key])].join(
    ".",
  );
  return {
    status: "upload",
    upload: { url: result.uploadUrl, token, maxBytes: result.maxBytes },
  };
}

function question(ctx: EnrollmentContext, business: Business) {
  return signature(ctx, "question", [business.id, business.infoRequest]);
}

function businessState(ctx: EnrollmentContext, business: Business): State {
  switch (business.status) {
    case "awaiting_email_verification":
      return {
        status: "email",
        email: business.contactEmail,
        deadline: business.contactEmailVerificationExpiresAt ?? undefined,
      };
    case "pending":
      return business.infoRequest &&
        !business.infoRequest.answeredAt &&
        !business.infoRequest.answer
        ? {
            status: "info",
            message: business.infoRequest.request,
            question: question(ctx, business),
          }
        : { status: "pending" };
    case "rejected":
      return {
        status: "rejected",
        message: business.decisionReason ?? undefined,
      };
    case "approved":
      return { status: "approved" };
  }
}

async function apply(
  ctx: EnrollmentContext,
  input: Extract<Action, { action: "apply" }>,
  previous?: Business,
) {
  const {
    action: _action,
    registrationDocument,
    taxCertificate,
    ...applicant
  } = input;
  const website = z
    .url({ protocol: /^https?$/ })
    .max(300)
    .safeParse(ctx.website);
  if (!website.success)
    throw new CmoConflictError(
      "Set a valid project website before applying for ads.",
    );
  const body = {
    ...applicant,
    website: website.data,
    profileId: ctx.profileId,
    currency: "USD",
    applyingFor: "client",
    clientNote: "CMO manages advertising campaigns for this client.",
    registrationDocumentKey: documentKey(ctx, registrationDocument),
    taxCertificateKey: documentKey(ctx, taxCertificate),
  };
  const business = businessSchema.parse(
    await zernioRequest(businesses, {
      method: "POST",
      body,
      idempotencyKey: signature(ctx, "apply", [previous?.id, body]),
    }),
  );
  requireMatch(business.profileId === ctx.profileId);
  await ctx.save({ enrollmentId: business.id });
  checkTerms(business);
  return businessState(ctx, business);
}

async function update(
  ctx: EnrollmentContext,
  business: Business,
  path: string,
  body?: unknown,
): Promise<State> {
  const result = businessSchema.parse(
    await zernioRequest(
      `${businesses}/${encodeURIComponent(business.id)}${path}`,
      {
        method: path ? "POST" : "PATCH",
        body,
        idempotencyKey: signature(ctx, "update", [
          business.id,
          path,
          body,
          business.contactEmailVerificationSentAt,
          business.infoRequest?.id,
        ]),
      },
    ),
  );
  requireMatch(result.id === business.id && result.profileId === ctx.profileId);
  checkTerms(result);
  return businessState(ctx, result);
}

async function currentAccount(ctx: EnrollmentContext, business: Business) {
  const query = new URLSearchParams({
    profileId: ctx.profileId,
    platform: "googleads",
  });
  const result = z
    .object({ data: z.array(managedAccountSchema), pagination })
    .parse(await zernioRequest(`${accounts}?${query}`));
  // One profile per project, one managed Google account. A retry must recover
  // an accepted open even after the provider's idempotency window expires.
  requireMatch(!result.pagination.hasMore && result.data.length <= 1);
  const account = result.data.at(0);
  if (ctx.managedAccountId) requireMatch(account?.id === ctx.managedAccountId);
  if (account) {
    requireMatch(
      account.profileId === ctx.profileId &&
        account.enrollmentId === business.id &&
        account.platform === "googleads",
    );
  }
  return account;
}

async function openAccount(
  ctx: EnrollmentContext,
  business: Business,
): Promise<State> {
  const result = z
    .object({
      managedByZernio: z.literal(true),
      waitingFor: z.string().optional(),
      account: z.object({
        id,
        platform: z.literal("googleads"),
        enrollmentId: id,
        feeBps: z.number().int(),
        currency: z.string(),
      }),
    })
    .parse(
      await zernioRequest(accounts, {
        method: "POST",
        body: {
          enrollmentId: business.id,
          profileId: ctx.profileId,
          platform: "googleads",
          timeZone: ctx.timeZone,
        },
        idempotencyKey: signature(ctx, "open-google", business.id),
      }),
    );
  requireMatch(result.account.enrollmentId === business.id);
  checkTerms(result.account);
  await ctx.save({
    enrollmentId: business.id,
    managedAccountId: result.account.id,
  });
  // Even a 201 needs discovery: account.adAccountId is the network id, not
  // Zernio's v2 ad account id. Refresh also picks up Google verification.
  return {
    status: result.waitingFor === "capacity" ? "capacity" : "provisioning",
  };
}

async function resolveAccount(
  ctx: EnrollmentContext,
  business: Business,
  account: ManagedAccount,
) {
  const { accountId, platformAdAccountId } = account;
  if (!accountId || !platformAdAccountId) return false;
  requireMatch(/^\d+$/.test(platformAdAccountId));
  const query = new URLSearchParams({
    profileId: ctx.profileId,
    platform: "google",
    connectionId: accountId,
    adAccountId: platformAdAccountId,
  });
  const result = z
    .object({
      data: z.array(
        z.object({
          id,
          platform: id,
          platformAdAccountId: id,
          currency: z.string().nullable(),
        }),
      ),
      pagination,
    })
    .parse(await zernioRequest(`/ad-accounts?${query}`));
  requireMatch(!result.pagination.hasMore && result.data.length <= 1);
  const discovered = result.data.at(0);
  if (!discovered) return false;
  requireMatch(
    discovered.platform === "google" &&
      discovered.platformAdAccountId === platformAdAccountId &&
      discovered.currency === "USD",
  );
  await ctx.save({
    enrollmentId: business.id,
    managedAccountId: account.id,
    accountId,
    platformAdAccountId,
    adAccountId: discovered.id,
  });
  return true;
}

async function accountState(
  ctx: EnrollmentContext,
  business: Business,
  account: ManagedAccount,
  verification: Verification | undefined,
  input: Action,
): Promise<State> {
  if (!ctx.managedAccountId)
    await ctx.save({ enrollmentId: business.id, managedAccountId: account.id });
  switch (account.state) {
    case "failed":
      return {
        status: "failed",
        message: "Google Ads setup failed. Contact support.",
      };
    case "settling":
    case "closed":
      return { status: "closed" };
    case "requested":
      return {
        status: account.waitingFor === "capacity" ? "capacity" : "provisioning",
      };
  }
  if (
    verification?.platformAdAccountId &&
    verification.platformAdAccountId !== account.platformAdAccountId
  )
    throw new CmoConflictError(
      "Google could not confirm this account's verification status.",
    );
  if (
    verification?.display === "handled" &&
    !(
      verification.stage === "not_asked" ||
      (verification.stage === "verified" && verification.verified === true)
    )
  ) {
    return {
      status: "pending",
      message:
        "Google is checking your business. Check back before adding money or launching ads.",
    };
  }
  if (verification?.display === "verify_with_google") {
    const link = verificationUrl.safeParse(verification.link);
    requireMatch(link.success);
    return {
      status: "google",
      link: link.data,
      deadline: verification.deadline ?? undefined,
    };
  }
  if (verification?.display === "documents_needed") {
    requireMatch(verification.needs?.length);
    if (input.action === "documents") {
      const expected = verification.needs;
      if (
        (input.registrationDocument &&
          !expected.includes("registration_document")) ||
        (input.representativeId && !expected.includes("representative_id"))
      ) {
        throw new CmoConflictError(
          "The requested documents changed. Refresh and try again.",
        );
      }
      await update(ctx, business, "", {
        registeredAddress: input.registeredAddress,
        representativeIdDocumentKey: documentKey(ctx, input.representativeId),
        registrationDocumentKey: documentKey(ctx, input.registrationDocument),
      });
      return {
        status: "pending",
        message: "Verification details submitted. Refresh to check the review.",
      };
    }
    return {
      status: "documents",
      needs: verification.needs,
      deadline: verification.deadline ?? undefined,
    };
  }
  if (account.state === "paused" || account.state === "suspended") {
    if (account.state === "paused" && account.status === "paused_budget") {
      if (!(await resolveAccount(ctx, business, account))) {
        return { status: "provisioning" };
      }
      return {
        status: "paused",
        budgetPaused: true,
        message:
          "Ad delivery is paused by the budget. Check the monthly limit and remaining funds.",
      };
    }
    return {
      status: "paused",
      message: "Ad delivery is paused. Contact support before resuming.",
    };
  }
  if (
    account.status !== "active" ||
    !verification ||
    !(await resolveAccount(ctx, business, account))
  ) {
    return { status: "provisioning" };
  }
  return { status: "ready" };
}

async function processEnrollment(
  ctx: EnrollmentContext,
  input: Action,
): Promise<State> {
  if (input.action === "upload") return upload(ctx, input.contentType);
  const query = new URLSearchParams({
    profileId: ctx.profileId,
    include: "googleVerifications",
    limit: "100",
  });
  const {
    data,
    pagination: page,
    googleVerifications,
  } = z
    .object({
      data: z.array(businessSchema),
      pagination,
      googleVerifications: z.array(verificationSchema).optional(),
    })
    .parse(await zernioRequest(`${businesses}?${query}`));
  requireMatch(
    !page.hasMore && data.every((item) => item.profileId === ctx.profileId),
  );
  // A rejected application can be replaced. A single newer application in
  // this private profile also recovers a successful create whose save failed.
  const active = data.filter((item) => item.status !== "rejected");
  requireMatch(active.length <= 1);
  const business = active.at(0) ?? data.at(0);
  if (ctx.enrollmentId && ctx.enrollmentId !== business?.id) {
    requireMatch(
      !ctx.managedAccountId &&
        data.some(
          (item) => item.id === ctx.enrollmentId && item.status === "rejected",
        ),
    );
  }
  if (!business) {
    requireMatch(!ctx.managedAccountId);
    return input.action === "apply" ? apply(ctx, input) : { status: "new" };
  }
  if (business.id !== ctx.enrollmentId)
    await ctx.save({ enrollmentId: business.id });
  if (business.status === "rejected" && input.action === "apply") {
    requireMatch(!ctx.managedAccountId);
    return apply(ctx, input, business);
  }
  checkTerms(business);
  const state = businessState(ctx, business);
  if (state.status === "email") {
    if (input.action === "verify")
      return update(ctx, business, "/verify-email", { code: input.code });
    if (input.action === "resend")
      return update(ctx, business, "/resend-verification");
    if (input.action === "email")
      return update(ctx, business, "/contact-email", {
        contactEmail: input.contactEmail,
      });
  }
  if (state.status === "info" && input.action === "answer") {
    if (state.question !== input.question) {
      throw new CmoConflictError(
        "The review question changed. Refresh and answer the latest request.",
      );
    }
    return update(ctx, business, "/info-answer", {
      answer: input.note,
      requestId: business.infoRequest?.id ?? undefined,
      documentKeys: input.documents?.map((token) => documentKey(ctx, token)),
    });
  }
  if (state.status !== "approved") return state;
  const account = await currentAccount(ctx, business);
  if (!account)
    return input.action === "open" ? openAccount(ctx, business) : state;
  const verification = googleVerifications?.find(
    (item) =>
      item.managedAdAccountId === account.id &&
      item.enrollmentId === business.id,
  );
  return accountState(ctx, business, account, verification, input);
}

export async function manageEnrollment(
  ctx: EnrollmentContext,
  input: Action,
): Promise<State> {
  requireMatch(ctx.projectId && ctx.profileId);
  try {
    return await processEnrollment(ctx, input);
  } catch (error) {
    if (!(error instanceof ZernioApiError)) throw error;
    if (error.code === "usage_billing_required" || error.status === 402) {
      throw new CmoConflictError(
        "Managed ad billing is unavailable. Contact support.",
      );
    }
    if (
      input.action === "verify" &&
      (error.status === 400 || error.code === "too_many_attempts")
    ) {
      throw new CmoConflictError(
        "The code is incorrect or expired. Request a new code if needed.",
      );
    }
    if (error.status === 429)
      throw new CmoConflictError(
        "Too many requests. Wait a minute before trying again.",
      );
    if (error.status === 404 || error.status === 403) {
      throw new CmoConflictError(
        "Managed Google Ads is unavailable for this project. Contact support.",
      );
    }
    if (error.status === 409) {
      throw new CmoConflictError(
        "The application may already exist or may have changed. Refresh or contact support.",
      );
    }
    if (error.status === 400)
      throw new CmoConflictError(
        "Check your advertiser details and upload any requested documents again.",
      );
    throw error;
  }
}
