import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import {
  isValidZernioCallback,
  SOCIAL_POST_MIN_SCHEDULE_LEAD_MS,
} from "@sokosumi/utils";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";

import { getEnv } from "@/config/env";
import { SocialAccountChoiceRequiredError } from "@/helpers/social-account-choice";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { publicDriveUrl } from "@/lib/drive-blob";
import { createNewsletterIssueRequestSchema } from "@/schemas/newsletter.schema";
import { tikTokPostSettingsSchema } from "@/schemas/social-post.schema";
import {
  decideCmoAdChange,
  storedSearchReviews,
} from "@/services/cmo-ad-tuning.service";
import {
  assertCmoAdCampaignLaunchable,
  listCmoAdCampaigns,
  setCmoAdCampaignStatus,
} from "@/services/cmo-ads.service";
import { cmoPaidFor } from "@/services/cmo-billing.service";
import {
  CmoError,
  type Cuso,
  requireCuso,
  startCmoProductionForProject,
} from "@/services/cmo-cuso.service";
import { approveCmoDraft } from "@/services/cmo-drafts.service";
import { sendCmoNewsletterIssue } from "@/services/cmo-newsletter.service";
import { requireCmoStrategyFitted } from "@/services/cmo-strategy.service";
import { completeComposioCallback } from "@/services/composio-callback-completion.service";
import {
  approveMarketingStrategy,
  parseMarketingPlan,
} from "@/services/marketing-strategy.service";
import { renderNewsletterIssuePreview } from "@/services/newsletter-issues.service";
import { getProjectAdCampaignDetails } from "@/services/project-ad-accounts.service";
import { finalizeProjectSocialConnection } from "@/services/project-social-connections.service";
import { scheduleSocialAccountRefresh } from "@/services/social-account-sync";

import { cmoMcpCallbackUrl, sanitizeCmoErrorMessage } from "./resource";

const SOCIAL_CALLBACK_TTL_MS = 15 * 60 * 1_000;
const APPROVAL_LINK_TTL_MS = 15 * 60 * 1_000;
const POLAR_DONE_TTL_MS = 24 * 60 * 60 * 1_000;
const CALLBACK_HMAC_PURPOSE = "cmo-mcp-social-callback-v1";
const APPROVAL_HMAC_PURPOSE = "cmo-mcp-human-approval-v1";
const POLAR_DONE_HMAC_PURPOSE = "cmo-mcp-polar-done-v1";
const APPROVAL_VERIFICATION_PREFIX = "cmo_mcp_approval:";

const polarDoneStateSchema = z.object({
  kind: z.literal("polar_done"),
  projectId: z.string().uuid(),
  exp: z.number().int().positive(),
});

const socialStateSchema = z.object({
  kind: z.literal("social_init"),
  userId: z.string().min(1),
  projectId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  provider: z.string().min(1),
  exp: z.number().int().positive(),
});

const socialChoiceTokenSchema = z.object({
  kind: z.literal("social_choice"),
  userId: z.string().min(1),
  projectId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  provider: z.string().min(1),
  connectionId: z.string().min(1),
  callbackProof: z.string().min(1).optional(),
  zernioConnectionId: z.string().min(1).optional(),
  exp: z.number().int().positive(),
});

const approvalStrategyPayloadSchema = z.object({
  kind: z.literal("human_approval"),
  action: z.literal("approve_strategy"),
  nonce: z.string().min(16),
  userId: z.string().min(1),
  projectId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  strategyId: z.string().uuid(),
  strategyUpdatedAt: z.string().min(1),
  exp: z.number().int().positive(),
});

const approvalDraftPayloadSchema = z.object({
  kind: z.literal("human_approval"),
  action: z.literal("approve_draft"),
  nonce: z.string().min(16),
  userId: z.string().min(1),
  projectId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  postId: z.string().uuid(),
  expectedRevision: z.number().int().min(0),
  draftDigest: z.string().length(64),
  tikTokSettings: tikTokPostSettingsSchema.optional(),
  exp: z.number().int().positive(),
});

const approvalNewsletterSendPayloadSchema = z.object({
  kind: z.literal("human_approval"),
  action: z.literal("send_newsletter_issue"),
  nonce: z.string().min(16),
  userId: z.string().min(1),
  projectId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  issueId: z.string().uuid(),
  expectedRevision: z.number().int().min(0),
  issueDigest: z.string().length(64),
  scheduledAt: z.string().datetime().optional(),
  timezone: z.string().min(1).max(80).optional(),
  exp: z.number().int().positive(),
});

const approvalAdResumePayloadSchema = z.object({
  kind: z.literal("human_approval"),
  action: z.literal("resume_ad_campaign"),
  nonce: z.string().min(16),
  userId: z.string().min(1),
  projectId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  accountId: z.string().min(1),
  campaignId: z.string().min(1),
  campaignDigest: z.string().length(64),
  exp: z.number().int().positive(),
});

const approvalAdTuningPayloadSchema = z.object({
  kind: z.literal("human_approval"),
  action: z.literal("apply_ad_tuning"),
  nonce: z.string().min(16),
  userId: z.string().min(1),
  projectId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  reviewId: z.string().uuid(),
  index: z.number().int().nonnegative(),
  proposalDigest: z.string().length(64),
  exp: z.number().int().positive(),
});

const humanApprovalPayloadSchema = z.discriminatedUnion("action", [
  approvalStrategyPayloadSchema,
  approvalDraftPayloadSchema,
  approvalNewsletterSendPayloadSchema,
  approvalAdResumePayloadSchema,
  approvalAdTuningPayloadSchema,
]);

type TikTokPostSettings = z.infer<typeof tikTokPostSettingsSchema>;

export type CmoPolarDoneState = z.infer<typeof polarDoneStateSchema>;
export type CmoSocialCallbackState = z.infer<typeof socialStateSchema>;
type CmoSocialChoicePayload = z.infer<typeof socialChoiceTokenSchema>;
export type CmoHumanApprovalPayload = z.infer<
  typeof humanApprovalPayloadSchema
>;

function signingKey(purpose: string): Buffer {
  return createHmac("sha256", getEnv().BETTER_AUTH_SECRET)
    .update(purpose)
    .digest();
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function signPayload(payload: object, purpose = CALLBACK_HMAC_PURPOSE): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = createHmac("sha256", signingKey(purpose))
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyPayload<T>(
  token: string | null | undefined,
  schema: z.ZodType<T>,
  now = Date.now(),
  purpose = CALLBACK_HMAC_PURPOSE,
): T | null {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const encoded = token.slice(0, dot);
  const providedSig = token.slice(dot + 1);
  const expectedSig = createHmac("sha256", signingKey(purpose))
    .update(encoded)
    .digest("base64url");
  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return null;
  }
  try {
    const json = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as unknown;
    const parsed = schema.safeParse(json);
    if (!parsed.success) return null;
    const data = parsed.data as { exp?: number };
    if (typeof data.exp !== "number" || data.exp <= now) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

interface ApprovalMedia {
  name: string;
  kind: string;
  pathname: string;
}

function approvalMediaOf(value: unknown): ApprovalMedia[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const ref = item as Record<string, unknown>;
    return [
      {
        name: typeof ref.name === "string" ? ref.name : "file",
        kind: typeof ref.kind === "string" ? ref.kind : "file",
        pathname: typeof ref.pathname === "string" ? ref.pathname : "",
      },
    ];
  });
}

/** Everything a person approves on a post, with the digest a link is bound to. */
export interface DraftApprovalSnapshot {
  id: string;
  provider: string;
  status: string;
  revision: number;
  text: string;
  firstComment: string | null;
  media: ApprovalMedia[];
  threadParts: { position: number; text: string; media: ApprovalMedia[] }[];
  quotedText: string | null;
  scheduledAt: Date | null;
  timezone: string | null;
  account: string | null;
  digest: string;
}

export async function readDraftApprovalSnapshot(
  projectId: string,
  postId: string,
): Promise<DraftApprovalSnapshot | null> {
  const post = await prisma.socialPost.findFirst({
    where: { id: postId, projectId },
    select: {
      id: true,
      provider: true,
      status: true,
      revision: true,
      text: true,
      firstComment: true,
      media: true,
      quotedPostId: true,
      quotedPost: { select: { text: true } },
      scheduledAt: true,
      timezone: true,
      socialConnectionId: true,
      socialConnection: {
        select: { externalHandle: true, displayName: true },
      },
      threadParts: {
        orderBy: { position: "asc" },
        select: { position: true, text: true, media: true },
      },
    },
  });
  if (!post) return null;
  const media = approvalMediaOf(post.media);
  const threadParts = post.threadParts.map((part) => ({
    position: part.position,
    text: part.text,
    media: approvalMediaOf(part.media),
  }));
  const pathnames = (list: ApprovalMedia[]) =>
    list.map((item) => item.pathname);
  return {
    id: post.id,
    provider: post.provider,
    status: post.status,
    revision: post.revision,
    text: post.text,
    firstComment: post.firstComment,
    media,
    threadParts,
    quotedText: post.quotedPost?.text ?? null,
    scheduledAt: post.scheduledAt,
    timezone: post.timezone,
    account:
      post.socialConnection?.externalHandle ??
      post.socialConnection?.displayName ??
      null,
    digest: sha256Hex(
      JSON.stringify([
        post.provider,
        post.socialConnectionId,
        post.text,
        post.firstComment,
        pathnames(media),
        threadParts.map((part) => [
          part.position,
          part.text,
          pathnames(part.media),
        ]),
        post.quotedPostId,
        post.quotedPost?.text ?? null,
        post.scheduledAt?.toISOString() ?? null,
        post.timezone,
      ]),
    ),
  };
}

/** Everything a person approves on a newsletter send, with its digest. */
export interface NewsletterSendApprovalSnapshot {
  issue: {
    id: string;
    subject: string;
    previewText: string | null;
    template: string;
    content: unknown;
    status: string;
    revision: number;
  };
  senderName: string;
  replyTo: string;
  sendingDomain: {
    status: string;
    fromAddress: string;
    warmupPausedAt: Date | null;
  } | null;
  activeSubscribers: number;
  digest: string;
}

export async function readNewsletterSendApprovalSnapshot(
  projectId: string,
  issueId: string,
): Promise<NewsletterSendApprovalSnapshot | null> {
  const issue = await prisma.newsletterIssue.findFirst({
    where: { id: issueId, projectId },
    select: {
      id: true,
      newsletterId: true,
      subject: true,
      previewText: true,
      template: true,
      content: true,
      status: true,
      revision: true,
      newsletter: { select: { senderName: true, replyTo: true, brand: true } },
    },
  });
  if (!issue) return null;
  const [sendingDomain, activeSubscribers] = await Promise.all([
    prisma.newsletterSendingDomain.findUnique({
      where: { projectId },
      select: { status: true, fromAddress: true, warmupPausedAt: true },
    }),
    prisma.newsletterSubscriber.count({
      where: { newsletterId: issue.newsletterId, status: "ACTIVE" },
    }),
  ]);
  return {
    issue: {
      id: issue.id,
      subject: issue.subject,
      previewText: issue.previewText,
      template: issue.template,
      content: issue.content,
      status: issue.status,
      revision: issue.revision,
    },
    senderName: issue.newsletter.senderName,
    replyTo: issue.newsletter.replyTo,
    sendingDomain,
    activeSubscribers,
    digest: sha256Hex(
      JSON.stringify([
        issue.subject,
        issue.previewText,
        issue.template,
        issue.content,
        issue.newsletter.senderName,
        issue.newsletter.replyTo,
        issue.newsletter.brand,
        sendingDomain?.fromAddress ?? null,
        activeSubscribers,
      ]),
    ),
  };
}

type ApprovalCheckFailure = {
  ok: false;
  title: string;
  heading: string;
  message: string;
};

type GoogleCampaignDetails = Awaited<
  ReturnType<typeof getProjectAdCampaignDetails>
>;

/**
 * Everything a paused Google campaign would run with, one line each: where and
 * when it shows, what it says and where it leads. Sorted, and without Google's
 * own review states, so only a change someone made voids an approval link.
 */
function googleCampaignLines(
  details: GoogleCampaignDetails,
  ad: NonNullable<GoogleCampaignDetails["ad"]>,
): string[] {
  const sorted = (lines: string[]) => [...lines].sort();
  const texts = ad.search ?? ad.display;
  const { locations, languages } = details.targeting;
  const path = [ad.search?.path1, ad.search?.path2].filter(Boolean).join("/");
  return [
    `Countries: ${sorted(locations.map((place) => place.canonicalName)).join("; ") || "all countries"}`,
    `Languages: ${sorted(languages.map((language) => language.name)).join(", ") || "all languages"}`,
    `Starts: ${details.campaign.startDate ?? "when you approve"}`,
    `Ends: ${details.campaign.endDate ?? "no end date"}`,
    `Landing page: ${ad.finalUrl || "none"}`,
    ...(path ? [`Shown address ends with: /${path}`] : []),
    ...(ad.display
      ? [
          `Business name: ${ad.display.businessName}`,
          `Long headline: ${ad.display.longHeadline}`,
        ]
      : []),
    ...sorted((texts?.headlines ?? []).map((line) => `Headline: ${line}`)),
    ...sorted(
      (texts?.descriptions ?? []).map((line) => `Description: ${line}`),
    ),
    ...sorted(
      (ad.display?.images ?? []).map(
        (image) =>
          `Image (${image.role}, ${image.width}x${image.height}): ${image.assetId}`,
      ),
    ),
    ...sorted(
      details.keywords.map(
        (keyword) =>
          `Keyword (${keyword.matchType}, ${keyword.status}): ${keyword.text}`,
      ),
    ),
    ...sorted(
      details.sitelinks.map(
        (link) => `Sitelink: ${link.text} -> ${link.finalUrl}`,
      ),
    ),
    ...sorted(details.callouts.map((callout) => `Callout: ${callout.text}`)),
  ];
}

/** Everything a person approves when resuming a campaign, with its digest. */
export interface AdResumeApprovalSnapshot {
  ok: true;
  accountId: string;
  accountName: string;
  provider: string;
  campaignId: string;
  campaignName: string;
  dailyBudget: number;
  currency: string;
  creativeLines: string[];
  digest: string;
}

/**
 * Reads the paused campaign as the ad network has it now: its name, budget,
 * and what would run (keywords, ad texts, landing page). Throws the launch
 * check's own conflict when the campaign cannot be resumed at all.
 */
export async function readAdResumeApprovalSnapshot(
  cuso: Cuso,
  userId: string,
  ids: { accountId: string; campaignId: string },
): Promise<ApprovalCheckFailure | AdResumeApprovalSnapshot> {
  const accounts = await listCmoAdCampaigns({
    userId,
    projectId: cuso.projectId,
    range: "LAST_7_DAYS",
  });
  const entry = accounts.find((item) => item.account.id === ids.accountId);
  if (!entry || entry.failed) {
    return {
      ok: false,
      title: "Ad account unavailable",
      heading: "Could not verify ad campaign state",
      message:
        "The connected ad account could not be checked right now. Close this tab and ask your agent to verify the campaign.",
    };
  }
  const campaign = entry.campaigns.find((item) => item.id === ids.campaignId);
  if (!campaign || campaign.status !== "PAUSED") {
    return {
      ok: false,
      title: "Campaign status changed",
      heading: "Campaign is no longer paused",
      message:
        "This campaign was removed or is already active/ended. Close this tab and ask your agent to check its current status.",
    };
  }
  const { metaPack } = await assertCmoAdCampaignLaunchable({
    cuso,
    account: entry.account,
    campaign,
  });
  const currency = entry.account.currency.toUpperCase();
  const dailyBudget = campaign.dailyBudget ?? 0;
  let creativeLines: string[];
  if (metaPack) {
    const { preview } = metaPack;
    creativeLines = [
      `Headline: ${preview.headline}`,
      `Text: ${preview.primary}`,
      `Description: ${preview.description}`,
      `Button: ${preview.button}`,
      `Landing page: ${preview.url}`,
      `Media: ${preview.media.kind}`,
      `Audience: ${preview.country}, ${preview.language}`,
    ];
  } else {
    const details = await getProjectAdCampaignDetails({
      projectId: cuso.projectId,
      workspaceId: cuso.workspaceId,
      accountId: entry.account.id,
      campaignId: campaign.id,
      range: "LAST_7_DAYS",
    });
    const { ad } = details;
    if (!ad) {
      return {
        ok: false,
        title: "Campaign cannot be approved here",
        heading: "This campaign cannot be shown in full",
        message:
          "The campaign has no ad or more than one, so this page cannot show everything that would run. Start it in Google Ads or on app.cmo.xyz.",
      };
    }
    creativeLines = googleCampaignLines(details, ad);
  }
  return {
    ok: true,
    accountId: entry.account.id,
    accountName: entry.account.name,
    provider: entry.account.provider,
    campaignId: campaign.id,
    campaignName: campaign.name,
    dailyBudget,
    currency,
    creativeLines,
    digest: sha256Hex(
      JSON.stringify([
        entry.account.id,
        entry.account.provider,
        campaign.id,
        campaign.name,
        dailyBudget,
        currency,
        creativeLines,
      ]),
    ),
  };
}

/**
 * Hashes the exact Google Ads tuning proposal fields bound to a human apply link.
 */
export function hashAdProposalDigest(input: {
  campaignId: string;
  campaignName: string;
  index: number;
  action: string;
  text: string;
  criterion: string | null;
  fromMicros: number | null;
  toMicros: number | null;
}): string {
  return sha256Hex(
    JSON.stringify([
      input.campaignId,
      input.campaignName,
      input.index,
      input.action,
      input.text,
      input.criterion,
      input.fromMicros,
      input.toMicros,
    ]),
  );
}

/** What went wrong, in the service's own words when it is safe to show. */
function approvalFailureMessage(error: unknown, fallback: string): string {
  if (
    error instanceof CmoError ||
    (error instanceof HTTPException && error.status < 500)
  ) {
    const message = sanitizeCmoErrorMessage(error.message).slice(0, 300);
    if (message) return `${message} Close this tab and return to your agent.`;
  }
  return fallback;
}

export function signCmoPolarDoneState(
  input: Omit<CmoPolarDoneState, "kind" | "exp">,
  now = Date.now(),
): string {
  return signPayload(
    {
      kind: "polar_done",
      ...input,
      exp: now + POLAR_DONE_TTL_MS,
    },
    POLAR_DONE_HMAC_PURPOSE,
  );
}

export function verifyCmoPolarDoneState(
  token: string | null | undefined,
  now = Date.now(),
): CmoPolarDoneState | null {
  return verifyPayload(
    token,
    polarDoneStateSchema,
    now,
    POLAR_DONE_HMAC_PURPOSE,
  );
}

/**
 * Builds signed return/cancel callback URLs for Polar checkout so
 * `/callbacks/polar-done` verifies project ownership via an HMAC token rather
 * than trusting an arbitrary raw `projectId` query parameter.
 */
export function buildCmoPolarDoneUrls(input: {
  projectId: string;
  requestUrl: string;
  hostHeader?: string | null;
  now?: number;
}): { returnUrl: string; backUrl: string } {
  const state = signCmoPolarDoneState(
    { projectId: input.projectId },
    input.now,
  );
  const doneBase = cmoMcpCallbackUrl(
    "/callbacks/polar-done",
    input.requestUrl,
    input.hostHeader,
  );
  const returnUrl = new URL(doneBase);
  returnUrl.searchParams.set("state", state);
  const backUrl = new URL(doneBase);
  backUrl.searchParams.set("state", state);
  backUrl.searchParams.set("cancelled", "1");
  return { returnUrl: returnUrl.href, backUrl: backUrl.href };
}

export function signCmoSocialCallbackState(
  input: Omit<CmoSocialCallbackState, "kind" | "exp">,
  now = Date.now(),
): string {
  return signPayload(
    {
      kind: "social_init",
      ...input,
      exp: now + SOCIAL_CALLBACK_TTL_MS,
    },
    CALLBACK_HMAC_PURPOSE,
  );
}

export function verifyCmoSocialCallbackState(
  token: string | null | undefined,
  now = Date.now(),
): CmoSocialCallbackState | null {
  return verifyPayload(token, socialStateSchema, now, CALLBACK_HMAC_PURPOSE);
}

function signSocialChoiceToken(
  input: Omit<CmoSocialChoicePayload, "kind" | "exp">,
  now = Date.now(),
): string {
  return signPayload(
    {
      kind: "social_choice",
      ...input,
      exp: now + SOCIAL_CALLBACK_TTL_MS,
    },
    CALLBACK_HMAC_PURPOSE,
  );
}

function verifySocialChoiceToken(
  token: string | null | undefined,
  now = Date.now(),
): CmoSocialChoicePayload | null {
  return verifyPayload(
    token,
    socialChoiceTokenSchema,
    now,
    CALLBACK_HMAC_PURPOSE,
  );
}

export function verifyCmoHumanApprovalToken(
  token: string | null | undefined,
  now = Date.now(),
): CmoHumanApprovalPayload | null {
  return verifyPayload(
    token,
    humanApprovalPayloadSchema,
    now,
    APPROVAL_HMAC_PURPOSE,
  );
}

export type CreateCmoApprovalLinkInput =
  | {
      action: "approve_strategy";
      userId: string;
      projectId: string;
      workspaceId: string;
      strategyId: string;
      strategyUpdatedAt: string;
      requestUrl: string;
      hostHeader: string | null;
    }
  | {
      action: "approve_draft";
      userId: string;
      projectId: string;
      workspaceId: string;
      postId: string;
      expectedRevision: number;
      digest: string;
      tikTokSettings?: TikTokPostSettings;
      requestUrl: string;
      hostHeader: string | null;
    }
  | {
      action: "send_newsletter_issue";
      userId: string;
      projectId: string;
      workspaceId: string;
      issueId: string;
      expectedRevision: number;
      digest: string;
      scheduledAt?: string;
      timezone?: string;
      requestUrl: string;
      hostHeader: string | null;
    }
  | {
      action: "resume_ad_campaign";
      userId: string;
      projectId: string;
      workspaceId: string;
      accountId: string;
      campaignId: string;
      digest: string;
      requestUrl: string;
      hostHeader: string | null;
    }
  | {
      action: "apply_ad_tuning";
      userId: string;
      projectId: string;
      workspaceId: string;
      reviewId: string;
      index: number;
      campaignId: string;
      campaignName: string;
      proposalAction: string;
      text: string;
      criterion: string | null;
      fromMicros: number | null;
      toMicros: number | null;
      requestUrl: string;
      hostHeader: string | null;
    };

/**
 * Mints a single-use, short-lived, HMAC-signed human approval link bound to an
 * exact project, action, and target version/revision (ADR 0077 / ADR 0088).
 *
 * Persists a single-use nonce in `verification` (zero DB migration) so `POST
 * /callbacks/approve` can atomically consume the link exactly once across
 * stateless serverless instances.
 */
export async function createCmoHumanApprovalLink(
  input: CreateCmoApprovalLinkInput,
  now = Date.now(),
): Promise<{ approvalUrl: string; token: string; expiresAt: string }> {
  const nonce = randomBytes(24).toString("base64url");
  const exp = now + APPROVAL_LINK_TTL_MS;
  let payload: CmoHumanApprovalPayload;
  switch (input.action) {
    case "approve_strategy":
      payload = {
        kind: "human_approval",
        action: "approve_strategy",
        nonce,
        userId: input.userId,
        projectId: input.projectId,
        workspaceId: input.workspaceId,
        strategyId: input.strategyId,
        strategyUpdatedAt: input.strategyUpdatedAt,
        exp,
      };
      break;
    case "approve_draft":
      payload = {
        kind: "human_approval",
        action: "approve_draft",
        nonce,
        userId: input.userId,
        projectId: input.projectId,
        workspaceId: input.workspaceId,
        postId: input.postId,
        expectedRevision: input.expectedRevision,
        draftDigest: input.digest,
        ...(input.tikTokSettings
          ? { tikTokSettings: input.tikTokSettings }
          : {}),
        exp,
      };
      break;
    case "send_newsletter_issue":
      payload = {
        kind: "human_approval",
        action: "send_newsletter_issue",
        nonce,
        userId: input.userId,
        projectId: input.projectId,
        workspaceId: input.workspaceId,
        issueId: input.issueId,
        expectedRevision: input.expectedRevision,
        issueDigest: input.digest,
        ...(input.scheduledAt ? { scheduledAt: input.scheduledAt } : {}),
        ...(input.timezone ? { timezone: input.timezone } : {}),
        exp,
      };
      break;
    case "resume_ad_campaign":
      payload = {
        kind: "human_approval",
        action: "resume_ad_campaign",
        nonce,
        userId: input.userId,
        projectId: input.projectId,
        workspaceId: input.workspaceId,
        accountId: input.accountId,
        campaignId: input.campaignId,
        campaignDigest: input.digest,
        exp,
      };
      break;
    case "apply_ad_tuning":
      payload = {
        kind: "human_approval",
        action: "apply_ad_tuning",
        nonce,
        userId: input.userId,
        projectId: input.projectId,
        workspaceId: input.workspaceId,
        reviewId: input.reviewId,
        index: input.index,
        proposalDigest: hashAdProposalDigest({
          campaignId: input.campaignId,
          campaignName: input.campaignName,
          index: input.index,
          action: input.proposalAction,
          text: input.text,
          criterion: input.criterion,
          fromMicros: input.fromMicros,
          toMicros: input.toMicros,
        }),
        exp,
      };
      break;
  }

  const token = signPayload(payload, APPROVAL_HMAC_PURPOSE);
  const nowDate = new Date(now);
  const expiresAtDate = new Date(exp);
  await prisma.verification.create({
    data: {
      identifier: `${APPROVAL_VERIFICATION_PREFIX}${nonce}`,
      value: sha256Hex(token),
      expiresAt: expiresAtDate,
      createdAt: nowDate,
      updatedAt: nowDate,
    },
  });

  const base = cmoMcpCallbackUrl(
    "/callbacks/approve",
    input.requestUrl,
    input.hostHeader,
  );
  const url = new URL(base);
  url.searchParams.set("token", token);
  return {
    approvalUrl: url.href,
    token,
    expiresAt: expiresAtDate.toISOString(),
  };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderCallbackHtml(input: {
  title: string;
  badge: string;
  heading: string;
  message: string;
  bodyHtml?: string;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(input.title)} | CMO.xyz</title>
  <style>
    :root { color-scheme: light; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #fafafa;
      color: #171717;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      padding: 24px;
    }
    main {
      width: 100%;
      max-width: 480px;
      background: #ffffff;
      border: 1px solid #e5e5e5;
      border-radius: 14px;
      padding: 28px 24px;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
    }
    .badge {
      display: inline-block;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.02em;
      text-transform: uppercase;
      color: #404040;
      background: #f5f5f5;
      border-radius: 999px;
      padding: 4px 10px;
      margin-bottom: 14px;
    }
    h1 { font-size: 20px; line-height: 1.3; margin: 0 0 10px; }
    p { font-size: 15px; line-height: 1.5; color: #525252; margin: 0 0 16px; }
    .preview {
      background: #f8f8f8;
      border: 1px solid #e5e5e5;
      border-radius: 10px;
      padding: 12px 14px;
      margin: 0 0 16px;
      font-size: 14px;
      line-height: 1.5;
      color: #262626;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .media {
      display: block;
      max-width: 100%;
      border-radius: 10px;
      margin: 0 0 16px;
    }
    .meta {
      font-size: 12px;
      color: #737373;
      margin: 0 0 12px;
    }
    .choice {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 12px;
      border: 1px solid #e5e5e5;
      border-radius: 10px;
      margin-bottom: 10px;
      cursor: pointer;
    }
    .choice strong { display: block; font-size: 14px; color: #171717; }
    .choice span { font-size: 12px; color: #737373; }
    button {
      width: 100%;
      margin-top: 8px;
      padding: 11px 16px;
      font-size: 14px;
      font-weight: 600;
      color: #ffffff;
      background: #171717;
      border: 0;
      border-radius: 10px;
      cursor: pointer;
    }
    footer {
      margin-top: 20px;
      padding-top: 14px;
      border-top: 1px solid #f0f0f0;
      font-size: 12px;
      color: #737373;
    }
  </style>
</head>
<body>
  <main>
    <div class="badge">${escapeHtml(input.badge)}</div>
    <h1>${escapeHtml(input.heading)}</h1>
    <p>${escapeHtml(input.message)}</p>
    ${input.bodyHtml ?? ""}
    <footer>CMO.xyz by Sumico, Inc.</footer>
  </main>
</body>
</html>`;
}

function htmlResponse(
  html: string,
  status: 200 | 400 | 409 | 500 = 200,
  options?: { media?: boolean },
) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; ${options?.media ? "img-src https:; media-src https:; " : ""}form-action 'self'; frame-ancestors 'none'`,
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

const DRAFT_CHANGED: ApprovalCheckFailure = {
  ok: false,
  title: "Draft changed",
  heading: "Draft changed since this link was created",
  message:
    "The post's text, thread, first comment, media, schedule or channel changed, or it is no longer waiting for approval. Close this tab and ask your agent for a fresh approval link.",
};

async function verifyPendingDraft(
  projectId: string,
  payload: z.infer<typeof approvalDraftPayloadSchema>,
): Promise<ApprovalCheckFailure | { ok: true; post: DraftApprovalSnapshot }> {
  const post = await readDraftApprovalSnapshot(projectId, payload.postId);
  if (
    !post ||
    post.status !== "NEEDS_APPROVAL" ||
    post.revision !== payload.expectedRevision ||
    post.digest !== payload.draftDigest
  ) {
    return DRAFT_CHANGED;
  }
  return { ok: true, post };
}

async function verifyPendingNewsletterSend(
  projectId: string,
  payload: z.infer<typeof approvalNewsletterSendPayloadSchema>,
): Promise<
  | ApprovalCheckFailure
  | { ok: true; snapshot: NewsletterSendApprovalSnapshot; fromAddress: string }
> {
  const snapshot = await readNewsletterSendApprovalSnapshot(
    projectId,
    payload.issueId,
  );
  if (
    !snapshot ||
    (snapshot.issue.status !== "DRAFT" &&
      snapshot.issue.status !== "NEEDS_APPROVAL") ||
    snapshot.issue.revision !== payload.expectedRevision ||
    snapshot.digest !== payload.issueDigest
  ) {
    return {
      ok: false,
      title: "Newsletter changed",
      heading: "Newsletter changed since this link was created",
      message:
        "The issue, its design, the sender, the reply address or the number of subscribers changed. Close this tab and ask your agent for a fresh send approval link.",
    };
  }
  const domain = snapshot.sendingDomain;
  if (!domain || domain.status !== "VERIFIED" || domain.warmupPausedAt) {
    return {
      ok: false,
      title: "Sending domain not ready",
      heading: "Sending address is not verified or is paused",
      message:
        "Verify and unpause your newsletter sending address before approving a send.",
    };
  }
  if (snapshot.activeSubscribers === 0) {
    return {
      ok: false,
      title: "No active subscribers",
      heading: "No active subscribers found",
      message:
        "Add at least one active subscriber before sending this newsletter issue.",
    };
  }
  if (payload.scheduledAt && Date.parse(payload.scheduledAt) <= Date.now()) {
    return {
      ok: false,
      title: "Send time passed",
      heading: "The planned send time has passed",
      message:
        "Close this tab and ask your agent for a fresh send approval link with a new time.",
    };
  }
  return { ok: true, snapshot, fromAddress: domain.fromAddress };
}

async function verifyPendingAdResume(
  cuso: Cuso,
  payload: z.infer<typeof approvalAdResumePayloadSchema>,
): Promise<ApprovalCheckFailure | AdResumeApprovalSnapshot> {
  const snapshot = await readAdResumeApprovalSnapshot(cuso, payload.userId, {
    accountId: payload.accountId,
    campaignId: payload.campaignId,
  });
  if (snapshot.ok && snapshot.digest !== payload.campaignDigest) {
    return {
      ok: false,
      title: "Campaign changed",
      heading: "Campaign changed since this link was created",
      message:
        "The campaign's name, daily budget, countries, languages, dates, keywords, ad texts, images or landing page changed. Close this tab and ask your agent for a fresh approval link.",
    };
  }
  return snapshot;
}

function mediaLine(media: { name: string; kind: string }[]): string | null {
  return media.length
    ? `Media: ${media.map((item) => `${item.name} (${item.kind})`).join(", ")}`
    : null;
}

function draftApprovalLines(post: DraftApprovalSnapshot): string {
  return [
    post.text,
    mediaLine(post.media),
    ...post.threadParts.flatMap((part) => [
      `\nThread part ${part.position + 1}:\n${part.text}`,
      mediaLine(part.media),
    ]),
    post.firstComment ? `\nFirst comment:\n${post.firstComment}` : null,
    post.quotedText ? `\nQuotes this post:\n${post.quotedText}` : null,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

/**
 * When an approved post really goes out, in the words the page and its button
 * use. Mirrors `approveCmoDraft`: TikTok publishes at once, and a post without
 * a time far enough ahead goes out two minutes after the click.
 */
export function draftApprovalTiming(
  post: Pick<DraftApprovalSnapshot, "provider" | "scheduledAt" | "timezone">,
  now = Date.now(),
): { note: string; button: string; message: string } {
  if (post.provider === "tiktok") {
    return {
      note: "Publishes on TikTok as soon as you approve",
      button: "Approve and publish on TikTok now",
      message:
        "Review the video and its settings below. Approving publishes it on TikTok right away.",
    };
  }
  if (
    post.scheduledAt &&
    post.scheduledAt.getTime() > now + SOCIAL_POST_MIN_SCHEDULE_LEAD_MS
  ) {
    return {
      note: `Scheduled for ${post.scheduledAt.toISOString()}${post.timezone ? ` (${post.timezone})` : ""}`,
      button: "Approve and schedule post",
      message: "Review the whole post below before scheduling it to publish.",
    };
  }
  return {
    note: "Goes out about two minutes after you approve",
    button: "Approve and publish in two minutes",
    message:
      "Review the whole post below. Approving publishes it about two minutes later.",
  };
}

/** The TikTok choices an approval carries, as the owner reads them. */
export function tikTokSettingLines(settings: TikTokPostSettings): string {
  const onOff = (allowed: boolean) => (allowed ? "allowed" : "off");
  return [
    `Who can see it: ${settings.privacyLevel === "PUBLIC_TO_EVERYONE" ? "everyone" : "only you"}`,
    `Comments: ${onOff(settings.allowComment)}`,
    `Duets: ${onOff(settings.allowDuet)}`,
    `Stitches: ${onOff(settings.allowStitch)}`,
    `Marked as promoting your own brand: ${settings.promotesOwnBrand ? "yes" : "no"}`,
    "You confirm TikTok's music usage terms for this video.",
  ].join("\n");
}

/**
 * The pictures and videos of a post, shown from Drive's public address. A file
 * in a data room, or one that cannot be read now, stays a name in the text.
 */
async function draftApprovalMediaHtml(
  post: DraftApprovalSnapshot,
): Promise<string> {
  const media = [
    ...post.media,
    ...post.threadParts.flatMap((part) => part.media),
  ].filter((item) => item.pathname);
  const shown = await Promise.all(
    media.map(async (item) => {
      const url = await publicDriveUrl(item.pathname).catch(() => null);
      if (!url) return "";
      return item.kind === "video"
        ? `<video class="media" controls preload="metadata" src="${escapeHtml(url)}"></video>`
        : `<img class="media" alt="${escapeHtml(item.name)}" src="${escapeHtml(url)}" />`;
    }),
  );
  return shown.join("\n");
}

async function verifyPendingAdTuning(
  projectId: string,
  payload: z.infer<typeof approvalAdTuningPayloadSchema>,
): Promise<
  | ApprovalCheckFailure
  | {
      ok: true;
      review: Awaited<ReturnType<typeof storedSearchReviews>>[number];
      proposal: Awaited<
        ReturnType<typeof storedSearchReviews>
      >[number]["proposals"][number];
    }
> {
  const reviews = await storedSearchReviews(projectId);
  const review = reviews.find((item) => item.id === payload.reviewId);
  const proposal = review?.proposals[payload.index];
  if (
    !review ||
    !proposal ||
    review.decisions.some((decision) => decision.index === payload.index)
  ) {
    return {
      ok: false,
      title: "Proposal expired",
      heading: "Ad optimization expired or already reviewed",
      message:
        "This recommendation is no longer pending. Close this tab and ask your agent to check current ad reviews.",
    };
  }
  if (
    hashAdProposalDigest({
      campaignId: review.campaignId,
      campaignName: review.name,
      index: payload.index,
      action: proposal.action,
      text: proposal.text,
      criterion: proposal.criterion,
      fromMicros: proposal.fromMicros,
      toMicros: proposal.toMicros,
    }) !== payload.proposalDigest
  ) {
    return {
      ok: false,
      title: "Proposal changed",
      heading: "Ad optimization changed since this link was created",
      message:
        "The weekly search review changed. Close this tab and ask your agent for a fresh approval link.",
    };
  }
  return { ok: true, review, proposal };
}

function providerLabel(provider: string): string {
  const labels: Record<string, string> = {
    x: "X",
    linkedin: "LinkedIn",
    instagram: "Instagram",
    facebook: "Facebook",
    youtube: "YouTube",
    tiktok: "TikTok",
  };
  return labels[provider.toLowerCase()] ?? provider;
}

/**
 * Minimal zero-website browser callback endpoints for CMO.xyz MCP handoffs:
 * - `GET /callbacks/polar-done`: Honest Polar checkout completion landing page
 * - `GET /callbacks/approve` + `POST /callbacks/approve`: Single-use signed human approval confirmation (ADR 0077)
 * - `GET /callbacks/social`: Signed social OAuth completion callback (Composio redemption + Zernio)
 * - `POST /callbacks/social/choose`: Account picker completion for multi-account logins
 */
export function createCmoMcpCallbacksRouter(): Hono {
  const callbacks = new Hono();

  callbacks.get("/polar-done", async (c) => {
    const cancelled =
      c.req.query("cancelled") === "1" || c.req.query("cancelled") === "true";
    if (cancelled) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Checkout cancelled",
          badge: "CMO.xyz",
          heading: "Checkout cancelled",
          message:
            "No charge was made. Close this tab and return to your agent whenever you are ready to subscribe.",
        }),
      );
    }

    const state = verifyCmoPolarDoneState(c.req.query("state"));
    const paid = state
      ? await cmoPaidFor(
          state.projectId,
          new Date(),
          createNetworkScope("mainnet"),
        ).catch(() => null)
      : null;

    if (paid?.subscribed || paid?.testerCreditsLeft) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Subscription active",
          badge: "CMO.xyz",
          heading: "Subscription active",
          message:
            "Your CMO.xyz plan is active. Close this tab and return to your agent to follow Cuso's progress.",
        }),
      );
    }

    return htmlResponse(
      renderCallbackHtml({
        title: "Payment received",
        badge: "CMO.xyz",
        heading: "Payment received, activating now",
        message:
          "Checkout finished and Polar is confirming your subscription. Close this tab and let your agent wait for confirmation.",
      }),
    );
  });

  // Read-only preview for human approval (never mutates on GET so link
  // previewers and scanners cannot trigger strategy or draft approvals).
  callbacks.get("/approve", async (c) => {
    const token = c.req.query("token");
    const payload = verifyCmoHumanApprovalToken(token);
    if (!token || !payload) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Approval link expired",
          badge: "CMO.xyz",
          heading: "Approval link expired or invalid",
          message:
            "This approval link is invalid or has expired. Close this tab and ask your agent for a fresh approval link.",
        }),
        400,
      );
    }

    const pendingRecord = await prisma.verification.findFirst({
      where: {
        identifier: `${APPROVAL_VERIFICATION_PREFIX}${payload.nonce}`,
        value: sha256Hex(token),
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    if (!pendingRecord) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Approval already used",
          badge: "CMO.xyz",
          heading: "Approval link already used or expired",
          message:
            "This single-use link is no longer active. Close this tab and ask your agent if you still need to approve.",
        }),
        409,
      );
    }

    try {
      const cuso = await requireCuso({
        userId: payload.userId,
        projectId: payload.projectId,
      });
      if (cuso.workspaceId !== payload.workspaceId) {
        return htmlResponse(
          renderCallbackHtml({
            title: "Invalid approval",
            badge: "CMO.xyz",
            heading: "Approval link could not be verified",
            message:
              "This link does not match your Cuso workspace. Close this tab and ask your agent for a new link.",
          }),
          400,
        );
      }

      const actionPath = new URL(c.req.url).pathname;

      if (payload.action === "approve_strategy") {
        const strategy = await prisma.marketingStrategy.findFirst({
          where: { id: payload.strategyId, projectId: cuso.projectId },
          select: { id: true, plan: true, updatedAt: true, approvedAt: true },
        });
        if (
          !strategy ||
          strategy.updatedAt.toISOString() !== payload.strategyUpdatedAt
        ) {
          return htmlResponse(
            renderCallbackHtml({
              title: "Strategy changed",
              badge: "CMO.xyz",
              heading: "Strategy changed since this link was created",
              message:
                "A newer revision exists. Close this tab and ask your agent to review the latest strategy and create a fresh approval link.",
            }),
            409,
          );
        }
        if (strategy.approvedAt) {
          return htmlResponse(
            renderCallbackHtml({
              title: "Strategy already approved",
              badge: "CMO.xyz",
              heading: "Strategy already approved",
              message:
                "This marketing strategy version was already approved. Close this tab and return to your agent to follow production.",
            }),
            409,
          );
        }
        const plan = parseMarketingPlan(strategy.plan);
        const calendarCount = plan?.calendar.length ?? 0;
        const summaryLines = [
          `Business: ${cuso.businessName}`,
          `Strategy ID: ${strategy.id}`,
          plan?.idea?.sentence ? `Summary: ${plan.idea.sentence}` : null,
          `Planned calendar entries: ${calendarCount}`,
        ]
          .filter(Boolean)
          .join("\n");

        const formHtml = `<div class="preview">${escapeHtml(summaryLines)}</div>
          <form method="post" action="${escapeHtml(actionPath)}">
            <input type="hidden" name="token" value="${escapeHtml(token)}" />
            <button type="submit">Approve strategy and start production</button>
          </form>`;
        return htmlResponse(
          renderCallbackHtml({
            title: "Approve strategy",
            badge: "CMO.xyz Approval",
            heading: `Approve ${cuso.businessName} strategy`,
            message:
              "Confirm that Cuso should lock in this exact 4-week marketing strategy and begin monthly content production.",
            bodyHtml: formHtml,
          }),
        );
      }

      if (payload.action === "approve_draft") {
        const verified = await verifyPendingDraft(cuso.projectId, payload);
        if (!verified.ok) {
          return htmlResponse(
            renderCallbackHtml({
              title: verified.title,
              badge: "CMO.xyz",
              heading: verified.heading,
              message: verified.message,
            }),
            409,
          );
        }
        const { post } = verified;
        const timing = draftApprovalTiming(post);
        const channel = post.account
          ? `${providerLabel(post.provider)} (${post.account})`
          : providerLabel(post.provider);
        const tikTokLines = payload.tikTokSettings
          ? `<div class="preview">${escapeHtml(tikTokSettingLines(payload.tikTokSettings))}</div>`
          : "";
        const formHtml = `<div class="meta">${escapeHtml(`${channel} · Revision ${post.revision} · ${timing.note}`)}</div>
        <div class="preview">${escapeHtml(draftApprovalLines(post))}</div>
        ${await draftApprovalMediaHtml(post)}
        ${tikTokLines}
        <form method="post" action="${escapeHtml(actionPath)}">
          <input type="hidden" name="token" value="${escapeHtml(token)}" />
          <button type="submit">${escapeHtml(timing.button)}</button>
        </form>`;
        return htmlResponse(
          renderCallbackHtml({
            title: "Approve post",
            badge: "CMO.xyz Approval",
            heading: `Approve ${providerLabel(post.provider)} post for ${cuso.businessName}`,
            message: timing.message,
            bodyHtml: formHtml,
          }),
          200,
          { media: true },
        );
      }

      if (payload.action === "send_newsletter_issue") {
        const verified = await verifyPendingNewsletterSend(
          cuso.projectId,
          payload,
        );
        if (!verified.ok) {
          return htmlResponse(
            renderCallbackHtml({
              title: verified.title,
              badge: "CMO.xyz",
              heading: verified.heading,
              message: verified.message,
            }),
            409,
          );
        }
        const { snapshot } = verified;
        const rendered = await renderNewsletterIssuePreview(
          { projectId: cuso.projectId, workspaceId: cuso.workspaceId },
          createNewsletterIssueRequestSchema.parse({
            subject: snapshot.issue.subject,
            previewText: snapshot.issue.previewText,
            template: snapshot.issue.template,
            content: snapshot.issue.content,
          }),
        );
        const summaryLines = [
          `Subject: ${snapshot.issue.subject}`,
          snapshot.issue.previewText
            ? `Preview: ${snapshot.issue.previewText}`
            : null,
          `From: ${snapshot.senderName} <${verified.fromAddress}>`,
          `Replies go to: ${snapshot.replyTo}`,
          `Layout: ${snapshot.issue.template}`,
          `Recipients: ${snapshot.activeSubscribers} active subscribers`,
          payload.scheduledAt
            ? `Scheduled for: ${payload.scheduledAt}${payload.timezone ? ` (${payload.timezone})` : ""}`
            : "Timing: Send immediately upon approval",
        ]
          .filter(Boolean)
          .join("\n");
        const formHtml = `<div class="preview">${escapeHtml(summaryLines)}</div>
        <div class="preview">${escapeHtml(rendered.text)}</div>
        <form method="post" action="${escapeHtml(actionPath)}">
          <input type="hidden" name="token" value="${escapeHtml(token)}" />
          <button type="submit">Approve and send newsletter</button>
        </form>`;
        return htmlResponse(
          renderCallbackHtml({
            title: "Approve newsletter",
            badge: "CMO.xyz Approval",
            heading: `Approve newsletter issue for ${cuso.businessName}`,
            message:
              "Confirm sending this exact issue to your active subscribers.",
            bodyHtml: formHtml,
          }),
        );
      }

      if (payload.action === "resume_ad_campaign") {
        const verified = await verifyPendingAdResume(cuso, payload);
        if (!verified.ok) {
          return htmlResponse(
            renderCallbackHtml({
              title: verified.title,
              badge: "CMO.xyz",
              heading: verified.heading,
              message: verified.message,
            }),
            409,
          );
        }
        const summaryLines = [
          `Account: ${verified.accountName} (${verified.provider})`,
          `Campaign: ${verified.campaignName}`,
          `Daily spend cap: ${verified.currency} ${verified.dailyBudget.toFixed(2)}/day`,
          ...verified.creativeLines,
        ].join("\n");
        const formHtml = `<div class="preview">${escapeHtml(summaryLines)}</div>
        <form method="post" action="${escapeHtml(actionPath)}">
          <input type="hidden" name="token" value="${escapeHtml(token)}" />
          <button type="submit">Approve and resume ad campaign</button>
        </form>`;
        return htmlResponse(
          renderCallbackHtml({
            title: "Resume ad campaign",
            badge: "CMO.xyz Approval",
            heading: `Resume paid campaign for ${cuso.businessName}`,
            message:
              "Resuming this campaign activates live ad spend up to its daily budget cap.",
            bodyHtml: formHtml,
          }),
        );
      }

      const verifiedTuning = await verifyPendingAdTuning(
        cuso.projectId,
        payload,
      );
      if (!verifiedTuning.ok) {
        return htmlResponse(
          renderCallbackHtml({
            title: verifiedTuning.title,
            badge: "CMO.xyz",
            heading: verifiedTuning.heading,
            message: verifiedTuning.message,
          }),
          409,
        );
      }
      const tuningLines = [
        `Campaign: ${verifiedTuning.review.name}`,
        `Action: ${verifiedTuning.proposal.action} (${verifiedTuning.proposal.text})`,
        `7d spend: ${verifiedTuning.review.currency.toUpperCase()} ${verifiedTuning.proposal.spend.toFixed(2)} (${verifiedTuning.proposal.clicks} clicks)`,
        verifiedTuning.proposal.fromMicros !== null &&
        verifiedTuning.proposal.toMicros !== null
          ? `Max CPC: ${(verifiedTuning.proposal.fromMicros / 1e6).toFixed(2)} -> ${(verifiedTuning.proposal.toMicros / 1e6).toFixed(2)}`
          : null,
      ]
        .filter(Boolean)
        .join("\n");
      const formHtml = `<div class="preview">${escapeHtml(tuningLines)}</div>
        <form method="post" action="${escapeHtml(actionPath)}">
          <input type="hidden" name="token" value="${escapeHtml(token)}" />
          <button type="submit">Approve and apply ad change</button>
        </form>`;
      return htmlResponse(
        renderCallbackHtml({
          title: "Apply ad tuning",
          badge: "CMO.xyz Approval",
          heading: `Apply ad optimization for ${cuso.businessName}`,
          message:
            "Review this search ad change before applying it to your live campaign.",
          bodyHtml: formHtml,
        }),
      );
    } catch (error) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Approval unavailable",
          badge: "CMO.xyz",
          heading: "Could not load approval details",
          message: approvalFailureMessage(
            error,
            "Close this tab and ask your agent to verify the item and create a new approval link.",
          ),
        }),
        409,
      );
    }
  });

  // Single-use POST confirmation: atomically consumes the verification nonce
  // and executes the exact bound strategy or draft approval.
  callbacks.post("/approve", async (c) => {
    const form = await c.req.parseBody();
    const token = typeof form.token === "string" ? form.token : null;
    const payload = verifyCmoHumanApprovalToken(token);
    if (!token || !payload) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Approval link expired",
          badge: "CMO.xyz",
          heading: "Approval link expired or invalid",
          message:
            "This approval link is invalid or has expired. Close this tab and ask your agent for a fresh link.",
        }),
        400,
      );
    }

    try {
      const cuso = await requireCuso({
        userId: payload.userId,
        projectId: payload.projectId,
      });
      if (cuso.workspaceId !== payload.workspaceId) {
        return htmlResponse(
          renderCallbackHtml({
            title: "Invalid approval",
            badge: "CMO.xyz",
            heading: "Approval could not be verified",
            message:
              "This link does not match your Cuso workspace. Close this tab and ask your agent for a new link.",
          }),
          400,
        );
      }

      // Verify live target matches the signed fingerprint BEFORE consuming.
      if (payload.action === "approve_strategy") {
        const strategy = await prisma.marketingStrategy.findFirst({
          where: { id: payload.strategyId, projectId: cuso.projectId },
          select: { id: true, updatedAt: true, approvedAt: true },
        });
        if (
          !strategy ||
          strategy.updatedAt.toISOString() !== payload.strategyUpdatedAt
        ) {
          return htmlResponse(
            renderCallbackHtml({
              title: "Strategy changed",
              badge: "CMO.xyz",
              heading: "Strategy changed before approval",
              message:
                "The strategy was updated after this link was issued. Close this tab and ask your agent for a fresh approval link.",
            }),
            409,
          );
        }
        if (strategy.approvedAt) {
          return htmlResponse(
            renderCallbackHtml({
              title: "Strategy already approved",
              badge: "CMO.xyz",
              heading: "Strategy already approved",
              message:
                "This marketing strategy version was already approved. Close this tab and return to your agent to follow production.",
            }),
            409,
          );
        }
      } else if (payload.action === "approve_draft") {
        const verified = await verifyPendingDraft(cuso.projectId, payload);
        if (!verified.ok) {
          return htmlResponse(
            renderCallbackHtml({
              title: verified.title,
              badge: "CMO.xyz",
              heading: verified.heading,
              message: verified.message,
            }),
            409,
          );
        }
      } else if (payload.action === "send_newsletter_issue") {
        const verified = await verifyPendingNewsletterSend(
          cuso.projectId,
          payload,
        );
        if (!verified.ok) {
          return htmlResponse(
            renderCallbackHtml({
              title: verified.title,
              badge: "CMO.xyz",
              heading: verified.heading,
              message: verified.message,
            }),
            409,
          );
        }
      } else if (payload.action === "resume_ad_campaign") {
        const verified = await verifyPendingAdResume(cuso, payload);
        if (!verified.ok) {
          return htmlResponse(
            renderCallbackHtml({
              title: verified.title,
              badge: "CMO.xyz",
              heading: verified.heading,
              message: verified.message,
            }),
            409,
          );
        }
      } else {
        const verified = await verifyPendingAdTuning(cuso.projectId, payload);
        if (!verified.ok) {
          return htmlResponse(
            renderCallbackHtml({
              title: verified.title,
              badge: "CMO.xyz",
              heading: verified.heading,
              message: verified.message,
            }),
            409,
          );
        }
      }

      // Atomically consume single-use nonce so replay / double-click cannot run twice.
      const consumed = await prisma.verification.deleteMany({
        where: {
          identifier: `${APPROVAL_VERIFICATION_PREFIX}${payload.nonce}`,
          value: sha256Hex(token),
          expiresAt: { gt: new Date() },
        },
      });
      if (consumed.count !== 1) {
        return htmlResponse(
          renderCallbackHtml({
            title: "Approval already used",
            badge: "CMO.xyz",
            heading: "Approval link already used or expired",
            message:
              "This single-use approval link has already been used or expired. Close this tab and return to your agent.",
          }),
          409,
        );
      }

      if (payload.action === "approve_strategy") {
        await requireCmoStrategyFitted(cuso, payload.strategyId);
        await approveMarketingStrategy({
          userId: payload.userId,
          projectId: cuso.projectId,
          workspaceId: cuso.workspaceId,
          strategyId: payload.strategyId,
        });
        await startCmoProductionForProject(cuso.projectId);
        return htmlResponse(
          renderCallbackHtml({
            title: "Strategy approved",
            badge: "CMO.xyz",
            heading: "Strategy approved",
            message:
              "Your 4-week marketing strategy is approved and Cuso is starting monthly production now. Close this tab and return to your agent.",
          }),
        );
      }

      if (payload.action === "approve_draft") {
        await approveCmoDraft({
          userId: payload.userId,
          projectId: cuso.projectId,
          postId: payload.postId,
          revision: payload.expectedRevision,
          ...(payload.tikTokSettings
            ? { tikTokSettings: payload.tikTokSettings }
            : {}),
        });
        return htmlResponse(
          renderCallbackHtml({
            title: "Post approved",
            badge: "CMO.xyz",
            heading: "Post approved",
            message: payload.tikTokSettings
              ? "The video is approved and is being published on TikTok now. Close this tab and return to your agent."
              : "The post has been approved and scheduled to publish. Close this tab and return to your agent.",
          }),
        );
      }

      if (payload.action === "send_newsletter_issue") {
        await sendCmoNewsletterIssue(
          { userId: payload.userId, projectId: cuso.projectId },
          payload.issueId,
          {
            revision: payload.expectedRevision,
            ...(payload.scheduledAt
              ? { scheduledAt: payload.scheduledAt }
              : {}),
            ...(payload.timezone ? { timezone: payload.timezone } : {}),
          },
        );
        return htmlResponse(
          renderCallbackHtml({
            title: "Newsletter approved",
            badge: "CMO.xyz",
            heading: payload.scheduledAt
              ? "Newsletter scheduled"
              : "Newsletter sending",
            message: payload.scheduledAt
              ? "Your newsletter issue is approved and scheduled for delivery. Close this tab and return to your agent."
              : "Your newsletter issue is approved and queued to send now. Close this tab and return to your agent.",
          }),
        );
      }

      if (payload.action === "resume_ad_campaign") {
        try {
          await setCmoAdCampaignStatus({
            userId: payload.userId,
            projectId: cuso.projectId,
            accountId: payload.accountId,
            campaignId: payload.campaignId,
            status: "ACTIVE",
          });
        } catch (error) {
          // The campaign did not start, so the click is not spent: the same
          // link works again until it expires.
          const now = new Date();
          await prisma.verification
            .create({
              data: {
                identifier: `${APPROVAL_VERIFICATION_PREFIX}${payload.nonce}`,
                value: sha256Hex(token),
                expiresAt: new Date(payload.exp),
                createdAt: now,
                updatedAt: now,
              },
            })
            .catch(() => undefined);
          throw error;
        }
        return htmlResponse(
          renderCallbackHtml({
            title: "Campaign resumed",
            badge: "CMO.xyz",
            heading: "Ad campaign resumed",
            message:
              "The campaign is now active. Close this tab and return to your agent.",
          }),
        );
      }

      await decideCmoAdChange(
        { userId: payload.userId, projectId: cuso.projectId },
        {
          reviewId: payload.reviewId,
          index: payload.index,
          decision: "apply",
        },
      );
      return htmlResponse(
        renderCallbackHtml({
          title: "Ad change applied",
          badge: "CMO.xyz",
          heading: "Ad change applied",
          message:
            "The campaign optimization was applied. Close this tab and return to your agent.",
        }),
      );
    } catch (error) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Approval failed",
          badge: "CMO.xyz",
          heading: "Could not complete approval",
          message: approvalFailureMessage(
            error,
            "Close this tab and ask your agent to inspect the current status and issue a fresh approval link if needed.",
          ),
        }),
        409,
      );
    }
  });

  callbacks.get("/social", async (c) => {
    const state = verifyCmoSocialCallbackState(c.req.query("state"));
    if (!state) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Link expired",
          badge: "CMO.xyz",
          heading: "Connection link expired",
          message:
            "This connection link is invalid or has expired. Close this tab and ask your agent for a fresh connection link.",
        }),
        400,
      );
    }

    const failed =
      /fail|error|cancel/i.test(c.req.query("status") ?? "") ||
      c.req.query("error") !== undefined;
    // A Zernio sign-in waiting for a pick also carries Zernio's own `connectionId`.
    const ownZernioConnection = c.req.query("connection");
    const connectionId = ownZernioConnection?.startsWith("zernio:")
      ? ownZernioConnection
      : (c.req.query("connectedAccountId") ??
        c.req.query("connected_account_id") ??
        c.req.query("connectionId") ??
        ownZernioConnection);

    if (
      failed ||
      !connectionId ||
      (connectionId.startsWith("zernio:") &&
        ((state.provider !== "linkedin" && state.provider !== "tiktok") ||
          (c.req.query("connected") !== undefined &&
            c.req.query("connected") !== state.provider) ||
          !isValidZernioCallback(new URL(c.req.url).searchParams)))
    ) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Connection not finished",
          badge: "CMO.xyz",
          heading: `${providerLabel(state.provider)} was not connected`,
          message:
            "The sign-in was cancelled or did not return an account. Close this tab and return to your agent to try again.",
        }),
        400,
      );
    }

    const isZernio = connectionId.startsWith("zernio:");
    const sessionUri =
      c.req.query("session_uri") ?? c.req.query("sessionUri") ?? undefined;
    const callbackProof = isZernio ? c.req.query("proof") : undefined;
    // Zernio names its connection only when the sign-in waits for a pick.
    // Hosted selections can also include it on completion.
    const zernioConnectionId = isZernio
      ? (c.req.query("connectionId") ?? undefined)
      : undefined;

    if (!isZernio && !sessionUri) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Connection incomplete",
          badge: "CMO.xyz",
          heading: `${providerLabel(state.provider)} callback was incomplete`,
          message:
            "The provider callback did not include a session reference. Close this tab and ask your agent for a fresh connection link.",
        }),
        400,
      );
    }

    try {
      const cuso = await requireCuso({
        userId: state.userId,
        projectId: state.projectId,
      });
      if (cuso.workspaceId !== state.workspaceId) {
        return htmlResponse(
          renderCallbackHtml({
            title: "Invalid connection",
            badge: "CMO.xyz",
            heading: "Connection could not be verified",
            message:
              "This link does not match your Cuso workspace. Close this tab and ask your agent for a new link.",
          }),
          400,
        );
      }

      if (!isZernio && sessionUri) {
        await completeComposioCallback({
          connectionId,
          sessionUri,
          userId: state.userId,
        });
      }

      const connection = await finalizeProjectSocialConnection({
        projectId: cuso.projectId,
        workspaceId: cuso.workspaceId,
        userId: state.userId,
        connectionId,
        ...(callbackProof ? { callbackProof } : {}),
        ...(zernioConnectionId ? { zernioConnectionId } : {}),
        offerChoice: true,
      });
      await scheduleSocialAccountRefresh({
        projectId: cuso.projectId,
        workspaceId: cuso.workspaceId,
        connectionId: connection.id,
        trigger: "connect",
      }).catch(() => undefined);

      return htmlResponse(
        renderCallbackHtml({
          title: "Connected",
          badge: "CMO.xyz",
          heading: `${providerLabel(state.provider)} connected`,
          message:
            "Your account is now connected to Cuso. Close this tab and return to your agent.",
        }),
      );
    } catch (error) {
      if (error instanceof SocialAccountChoiceRequiredError) {
        const choiceToken = signSocialChoiceToken({
          userId: state.userId,
          projectId: state.projectId,
          workspaceId: state.workspaceId,
          provider: state.provider,
          connectionId,
          ...(callbackProof ? { callbackProof } : {}),
          ...(zernioConnectionId ? { zernioConnectionId } : {}),
        });
        const actionPath = new URL(c.req.url).pathname.replace(
          /\/social\/?$/,
          "/social/choose",
        );
        const optionsHtml = error.choices
          .map((choice, index) => {
            const detail = [
              choice.handle ? `@${choice.handle}` : null,
              choice.kind === "page" ? "Page" : "Profile",
            ]
              .filter(Boolean)
              .join(" · ");
            return `<label class="choice">
              <input type="radio" name="accountChoiceId" value="${escapeHtml(choice.id)}"${index === 0 ? " checked" : ""} required />
              <div>
                <strong>${escapeHtml(choice.name)}</strong>
                <span>${escapeHtml(detail)}</span>
              </div>
            </label>`;
          })
          .join("");
        const formHtml = `<form method="post" action="${escapeHtml(actionPath)}">
          <input type="hidden" name="choiceToken" value="${escapeHtml(choiceToken)}" />
          ${optionsHtml}
          <button type="submit">Connect selected account</button>
        </form>`;
        return htmlResponse(
          renderCallbackHtml({
            title: "Choose account",
            badge: "CMO.xyz",
            heading: `Choose which ${providerLabel(state.provider)} account to connect`,
            message: "Pick the account Cuso should post to.",
            bodyHtml: formHtml,
          }),
        );
      }

      return htmlResponse(
        renderCallbackHtml({
          title: "Connection failed",
          badge: "CMO.xyz",
          heading: `Could not finish connecting ${providerLabel(state.provider)}`,
          message:
            "Close this tab and ask your agent to start the connection again.",
        }),
        409,
      );
    }
  });

  callbacks.post("/social/choose", async (c) => {
    const form = await c.req.parseBody();
    const choiceToken =
      typeof form.choiceToken === "string" ? form.choiceToken : null;
    const accountChoiceId =
      typeof form.accountChoiceId === "string"
        ? form.accountChoiceId.trim()
        : "";
    const payload = verifySocialChoiceToken(choiceToken);
    if (!payload || !accountChoiceId) {
      return htmlResponse(
        renderCallbackHtml({
          title: "Link expired",
          badge: "CMO.xyz",
          heading: "Selection expired",
          message:
            "This account picker has expired. Close this tab and ask your agent for a fresh connection link.",
        }),
        400,
      );
    }

    try {
      const cuso = await requireCuso({
        userId: payload.userId,
        projectId: payload.projectId,
      });
      if (cuso.workspaceId !== payload.workspaceId) {
        return htmlResponse(
          renderCallbackHtml({
            title: "Invalid selection",
            badge: "CMO.xyz",
            heading: "Selection could not be verified",
            message:
              "Close this tab and ask your agent for a fresh connection link.",
          }),
          400,
        );
      }
      const connection = await finalizeProjectSocialConnection({
        projectId: cuso.projectId,
        workspaceId: cuso.workspaceId,
        userId: payload.userId,
        connectionId: payload.connectionId,
        ...(payload.callbackProof
          ? { callbackProof: payload.callbackProof }
          : {}),
        ...(payload.zernioConnectionId
          ? { zernioConnectionId: payload.zernioConnectionId }
          : {}),
        accountChoiceId,
        offerChoice: true,
      });
      await scheduleSocialAccountRefresh({
        projectId: cuso.projectId,
        workspaceId: cuso.workspaceId,
        connectionId: connection.id,
        trigger: "connect",
      }).catch(() => undefined);

      return htmlResponse(
        renderCallbackHtml({
          title: "Connected",
          badge: "CMO.xyz",
          heading: `${providerLabel(payload.provider)} connected`,
          message:
            "Your account is now connected to Cuso. Close this tab and return to your agent.",
        }),
      );
    } catch {
      return htmlResponse(
        renderCallbackHtml({
          title: "Connection failed",
          badge: "CMO.xyz",
          heading: `Could not connect ${providerLabel(payload.provider)}`,
          message:
            "Close this tab and ask your agent to start the connection again.",
        }),
        409,
      );
    }
  });

  return callbacks;
}
