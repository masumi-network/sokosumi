import { Prisma } from "@sokosumi/database";
import { stripCmoInternalIds, withoutSokosumiLinks } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { sendEmail } from "@/clients/email.client";
import { getEnv } from "@/config/env";
import { jsonInput } from "@/helpers/prisma-json";
import { openCmoShareToken, signCmoShareToken } from "@/lib/cmo-share-token";
import { cmoEmailFrom } from "@/lib/cuso-email/config";
import prisma from "@/lib/db/prisma";
import { incrementRedisRateLimit } from "@/lib/redis-rate-limit";
import type {
  CmoSiteBuilder,
  CmoSiteBuilderUpdate,
  SharedCmoSeoChanges,
} from "@/schemas/cmo-seo-builder.schema";
import {
  CmoConflictError,
  CmoForbiddenError,
  type Cuso,
  type CusoTarget,
  cmoBusinessNameFromUrl,
  cmoPayer,
  findCusoForProject,
  requireCuso,
} from "@/services/cmo-cuso.service";
import { toSuggestion } from "@/services/cmo-seo.service";
import { mayApproveMarketingStrategy } from "@/services/marketing-strategy.service";
import {
  isTestCopyProject,
  TEST_COPY_NOTHING_AT_ONCE,
} from "@/services/project-test-copy";

const SHARE_TOKEN_PURPOSE = "cmo-seo-changes-share:v1";
const tokenSchema = z.object({ p: z.string().uuid(), v: z.number().int() });

/** One email to the builder an hour, so a button cannot flood an inbox. */
const SEND_GAP_MS = 60 * 60 * 1000;
/** Emails one member may send a day, across every Project they manage. */
const SENDS_A_DAY = 10;
const DAY_SECONDS = 24 * 60 * 60;
const CHANGES_SHOWN = 100;

const storedSchema = z.object({
  name: z.string().nullable(),
  email: z.string().nullable(),
  linkVersion: z.number().int().min(1),
  // A time nobody can read counts as never sent; the rest stays.
  sentAt: z.iso.datetime().nullable().catch(null),
  /** The member who sent the link last: they hear when the changes are live. */
  sentBy: z.string().nullable().catch(null),
});
type StoredSiteBuilder = z.infer<typeof storedSchema>;

const NO_BUILDER: StoredSiteBuilder = {
  name: null,
  email: null,
  linkVersion: 1,
  sentAt: null,
  sentBy: null,
};

function parseStored(value: unknown): StoredSiteBuilder {
  return storedSchema.safeParse(value).data ?? NO_BUILDER;
}

function shareUrl(projectId: string, linkVersion: number): string {
  const token = signCmoShareToken(SHARE_TOKEN_PURPOSE, {
    p: projectId,
    v: linkVersion,
  });
  const base = getEnv().CMO_APP_BASE_URL.replace(/\/+$/, "");
  return `${base}/share/seo-changes/${token}`;
}

function toSiteBuilder(
  projectId: string,
  stored: StoredSiteBuilder,
): CmoSiteBuilder {
  return {
    name: stored.name,
    email: stored.email,
    sentAt: stored.sentAt,
    shareUrl: shareUrl(projectId, stored.linkVersion),
  };
}

/**
 * The stored builder after an edit. A new email gets a new link, so the
 * person who had the old one can no longer open the changes. The owner can
 * also ask for a new link alone.
 */
export function nextSiteBuilder(
  stored: StoredSiteBuilder,
  input: CmoSiteBuilderUpdate,
): StoredSiteBuilder {
  const moved = input.email !== stored.email || input.newLink === true;
  return {
    name: input.name || null,
    email: input.email,
    linkVersion: moved ? stored.linkVersion + 1 : stored.linkVersion,
    sentAt: moved ? null : stored.sentAt,
    sentBy: moved ? null : stored.sentBy,
  };
}

async function storedSiteBuilder(projectId: string) {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { cmoSiteBuilder: true },
  });
  return project?.cmoSiteBuilder ?? null;
}

export async function readCmoSiteBuilder(
  projectId: string,
): Promise<CmoSiteBuilder> {
  return toSiteBuilder(
    projectId,
    parseStored(await storedSiteBuilder(projectId)),
  );
}

/**
 * Only an owner or admin names who gets mail in the business's name, and a
 * test copy never sends mail (ADR 0073).
 */
async function requireSiteBuilderManager(target: CusoTarget): Promise<Cuso> {
  const cuso = await requireCuso(target);
  if (await isTestCopyProject(cuso.projectId)) {
    throw new CmoConflictError(TEST_COPY_NOTHING_AT_ONCE);
  }
  const { organizationId } = await cmoPayer(cuso);
  const allowed = await mayApproveMarketingStrategy(target.userId, {
    id: cuso.workspaceId,
    userId: null,
    organizationId,
  });
  if (!allowed) {
    throw new CmoForbiddenError(
      "Only an owner or admin sets who builds the site",
    );
  }
  return cuso;
}

/** A write that lost a race reads the value again. */
const EDIT_ATTEMPTS = 3;

/**
 * Changes the stored builder from what it holds now, so a name saved in one
 * tab and a send from another both land. Null from `edit` leaves it alone.
 */
async function editStoredSiteBuilder(
  projectId: string,
  edit: (stored: StoredSiteBuilder) => StoredSiteBuilder | null,
): Promise<StoredSiteBuilder | null> {
  for (let attempt = 1; attempt <= EDIT_ATTEMPTS; attempt += 1) {
    const raw = await storedSiteBuilder(projectId);
    const next = edit(parseStored(raw));
    if (!next) return null;
    const { count } = await prisma.project.updateMany({
      where: {
        id: projectId,
        cmoSiteBuilder:
          raw === null ? { equals: Prisma.DbNull } : { equals: jsonInput(raw) },
      },
      data: { cmoSiteBuilder: jsonInput(next) },
    });
    if (count > 0) return next;
  }
  throw new CmoConflictError("Someone else changed this just now. Try again.");
}

export async function setCmoSiteBuilder(
  target: CusoTarget,
  input: CmoSiteBuilderUpdate,
): Promise<CmoSiteBuilder> {
  const cuso = await requireSiteBuilderManager(target);
  const next = await editStoredSiteBuilder(cuso.projectId, (stored) =>
    nextSiteBuilder(stored, input),
  );
  return toSiteBuilder(cuso.projectId, next ?? NO_BUILDER);
}

const approvedChanges = (projectId: string) =>
  ({ projectId, kind: "page_change", status: "approved" }) as const;

/**
 * Emails the builder a short note and the link to the page that shows the
 * approved changes. The changes stay on that page: nothing an owner or Cuso
 * wrote travels in the email. Replies go to the member who sent it.
 */
export async function sendCmoSeoChangesToBuilder(
  target: CusoTarget,
  now: Date = new Date(),
): Promise<CmoSiteBuilder> {
  const cuso = await requireSiteBuilderManager(target);
  const sendable = (stored: StoredSiteBuilder) => {
    if (!stored.email) {
      throw new CmoConflictError("Add the email of who builds your site first");
    }
    if (
      stored.sentAt &&
      now.getTime() - new Date(stored.sentAt).getTime() < SEND_GAP_MS
    ) {
      throw new CmoConflictError("Already sent in the last hour");
    }
    return stored.email;
  };
  const asked = sendable(parseStored(await storedSiteBuilder(cuso.projectId)));
  const [changeCount, owner] = await Promise.all([
    prisma.projectSeoSuggestion.count({
      where: approvedChanges(cuso.projectId),
    }),
    prisma.user.findUnique({
      where: { id: target.userId },
      select: { email: true, name: true, emailVerified: true },
    }),
  ]);
  if (changeCount === 0) {
    throw new CmoConflictError("Approve a change first");
  }
  // Replies go to this address, so it has to be one the member proved.
  if (!owner?.emailVerified) {
    throw new CmoConflictError("Verify your own email first");
  }
  const sentToday = await incrementRedisRateLimit(
    `cmo-site-builder:sends:${target.userId}`,
    DAY_SECONDS,
  );
  if (typeof sentToday === "number" && sentToday > SENDS_A_DAY) {
    throw new CmoConflictError("Sent too often today. Try again tomorrow.");
  }

  const { renderCmoSiteBuilderEmail } = await import("@sokosumi/email");
  // Two clicks at once: the second finds the first one's time and stops.
  let sentBefore: Pick<StoredSiteBuilder, "sentAt" | "sentBy"> = NO_BUILDER;
  let to = "";
  const claimed = await editStoredSiteBuilder(cuso.projectId, (stored) => {
    to = sendable(stored);
    // The owner sent it to the builder their page showed.
    if (to !== asked)
      throw new CmoConflictError(
        "Who builds your site changed just now. Check it, then send again.",
      );
    sentBefore = { sentAt: stored.sentAt, sentBy: stored.sentBy };
    return { ...stored, sentAt: now.toISOString(), sentBy: target.userId };
  });
  if (!claimed) throw new CmoConflictError("Already sent");

  try {
    const rendered = await renderCmoSiteBuilderEmail({
      actionUrl: shareUrl(cuso.projectId, claimed.linkVersion),
      businessName: cuso.businessName,
      // The page behind the link shows no more than this.
      changeCount: Math.min(changeCount, CHANGES_SHOWN),
      locale: "en",
      ownerName: owner.name,
      recipientName: claimed.name,
    });
    await sendEmail({
      from: cmoEmailFrom(getEnv()),
      to,
      tag: "cmo-site-builder",
      subject: rendered.subject,
      html: rendered.html,
      replyTo: owner.email,
      idempotencyKey: `cmo-site-builder:${cuso.projectId}:${claimed.sentAt}`,
    });
  } catch (error) {
    // Not sent, so the owner may try again now. Only this send's time goes
    // back: a name saved meanwhile stays, and a new address has no time.
    await editStoredSiteBuilder(cuso.projectId, (stored) =>
      stored.sentAt === claimed.sentAt
        ? {
            ...stored,
            sentAt: sentBefore.sentAt,
            sentBy: sentBefore.sentBy,
          }
        : null,
    ).catch(() => null);
    throw error;
  }
  return toSiteBuilder(cuso.projectId, claimed);
}

/**
 * The approved changes behind a builder's link, safe to show without an
 * account. Null for a bad token, a link the owner replaced, or a closed
 * Project.
 */
export async function readSharedCmoSeoChanges(
  token: string,
): Promise<SharedCmoSeoChanges | null> {
  const payload = tokenSchema.safeParse(
    openCmoShareToken(SHARE_TOKEN_PURPOSE, token),
  ).data;
  if (!payload) return null;

  const project = await prisma.project.findFirst({
    where: { id: payload.p, closedAt: null },
    select: { name: true, websiteUrl: true, cmoSiteBuilder: true },
  });
  if (!project) return null;
  if (parseStored(project.cmoSiteBuilder).linkVersion !== payload.v) {
    return null;
  }

  const [rows, total] = await Promise.all([
    prisma.projectSeoSuggestion.findMany({
      where: approvedChanges(payload.p),
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: CHANGES_SHOWN,
    }),
    prisma.projectSeoSuggestion.count({ where: approvedChanges(payload.p) }),
  ]);
  const webOrigin = getEnv().WEB_APP_BASE_URL || "https://app.sokosumi.com";
  const clean = (text: string) =>
    stripCmoInternalIds(withoutSokosumiLinks(text, webOrigin));
  const websiteUrl = project.websiteUrl ?? "";
  return {
    businessName:
      (websiteUrl ? cmoBusinessNameFromUrl(websiteUrl) : "") || project.name,
    websiteUrl,
    total,
    // The reasons stay with the owner: Cuso writes Search Console numbers
    // into them, and those are private.
    changes: rows.map(toSuggestion).map((change) => ({
      id: change.id,
      title: clean(change.title),
      pageUrl: change.pageUrl,
      element: change.element,
      currentText: change.currentText,
      newText: change.newText,
      // A technical fix has no text to paste: the audit's `why` says what
      // to change, and the owner approved sending exactly that.
      note:
        change.source !== "audit"
          ? null
          : change.newText
            ? change.body
              ? clean(change.body)
              : null
            : clean(change.why),
    })),
  };
}

/** One "they are live" email per member a day, across their Projects. */
const LIVE_NOTICES_A_DAY = 5;

/**
 * Tells the member who sent the builder the link that approved changes are
 * on the site now: one short email per audit, with a link to the SEO page.
 * Nobody sent a link: nobody asked a builder, so the page alone shows it.
 */
export async function tellSenderChangesLive(
  cuso: Pick<Cuso, "projectId" | "businessName">,
  changeCount: number,
  auditId: string,
): Promise<void> {
  const stored = parseStored(await storedSiteBuilder(cuso.projectId));
  if (changeCount === 0 || !stored.sentBy) return;
  if (await isTestCopyProject(cuso.projectId)) return;
  // Someone who left the workspace since hears nothing about it.
  // The lookup throws for one who is no member any more.
  const member = await findCusoForProject({
    userId: stored.sentBy,
    projectId: cuso.projectId,
  }).catch((error: unknown) => {
    if (error instanceof HTTPException && error.status === 404) return null;
    throw error;
  });
  if (!member) return;
  const sender = await prisma.user.findUnique({
    where: { id: stored.sentBy },
    select: { email: true, name: true, emailVerified: true },
  });
  if (!sender?.emailVerified) return;
  const sentToday = await incrementRedisRateLimit(
    `cmo-site-builder:live:${stored.sentBy}`,
    DAY_SECONDS,
  );
  if (typeof sentToday === "number" && sentToday > LIVE_NOTICES_A_DAY) return;
  const { renderCmoChangesLiveEmail } = await import("@sokosumi/email");
  const base = getEnv().CMO_APP_BASE_URL.replace(/\/+$/, "");
  const rendered = await renderCmoChangesLiveEmail({
    actionUrl: `${base}/seo?project=${encodeURIComponent(cuso.projectId)}`,
    businessName: cuso.businessName,
    builderName: stored.name,
    changeCount,
    locale: "en",
    recipientName: sender.name,
  });
  await sendEmail({
    from: cmoEmailFrom(getEnv()),
    to: sender.email,
    tag: "cmo-changes-live",
    subject: rendered.subject,
    html: rendered.html,
    idempotencyKey: `cmo-changes-live:${cuso.projectId}:${auditId}`,
  });
}
