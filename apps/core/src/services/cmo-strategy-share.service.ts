import { stripCmoInternalIds, withoutSokosumiLinks } from "@sokosumi/utils";
import { getEnv } from "@/config/env";
import { projectBrandName } from "@/helpers/cmo-project-name";
import {
  cmoStrategyShareUrl,
  signCmoStrategyShareToken,
  verifyCmoStrategyShareToken,
} from "@/lib/cmo-strategy-share";
import prisma from "@/lib/db/prisma";
import { parseBrandBrain } from "@/services/brand-brain.service";
import {
  CmoNotFoundError,
  cmoBusinessNameFromUrl,
} from "@/services/cmo-cuso.service";
import { parseMarketingPlan } from "@/services/marketing-strategy.service";

export interface CmoStrategyShareLink {
  token: string;
  shareUrl: string;
}

/**
 * Mints a public share link for the newest MarketingStrategy version on this
 * CMO Project.
 */
export async function createCmoStrategyShare(
  projectId: string,
): Promise<CmoStrategyShareLink> {
  const latest = await prisma.marketingStrategy.findFirst({
    where: { projectId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true },
  });
  if (!latest) {
    throw new CmoNotFoundError("No strategy to share yet");
  }
  const token = signCmoStrategyShareToken({
    projectId,
    strategyId: latest.id,
  });
  return {
    token,
    shareUrl: cmoStrategyShareUrl(token),
  };
}

/**
 * Resolves a public CMO strategy share token to a sanitized, read-only payload
 * safe for unauthenticated viewing. Returns null when the token is invalid or
 * the strategy no longer exists.
 */
export async function readSharedCmoStrategy(token: string) {
  const payload = verifyCmoStrategyShareToken(token);
  if (!payload) return null;

  const row = await prisma.marketingStrategy.findFirst({
    where: {
      id: payload.strategyId,
      projectId: payload.projectId,
      project: { closedAt: null },
    },
    select: {
      id: true,
      createdAt: true,
      approvedAt: true,
      plan: true,
      project: {
        select: {
          name: true,
          websiteUrl: true,
          brandBrain: {
            select: { body: true },
          },
        },
      },
    },
  });
  if (!row) return null;

  const parsedPlan = parseMarketingPlan(row.plan);
  if (!parsedPlan) return null;

  const parsedBrain = parseBrandBrain(row.project.brandBrain?.body);
  const webOrigin = getEnv().WEB_APP_BASE_URL || "https://app.sokosumi.com";
  const cleanText = (text: string) => withoutSokosumiLinks(text, webOrigin);
  const cleanFounderCopy = (text: string) =>
    stripCmoInternalIds(cleanText(text));
  const websiteUrl = row.project.websiteUrl ?? "";
  const businessName =
    (websiteUrl ? cmoBusinessNameFromUrl(websiteUrl) : "") ||
    projectBrandName(row.project.name) ||
    "CMO strategy";

  return {
    businessName,
    websiteUrl,
    brandSummary: parsedBrain?.summary ? cleanText(parsedBrain.summary) : null,
    gtmModel: parsedBrain?.gtmModel ?? null,
    alternatives: (parsedBrain?.alternatives ?? []).map((item) => ({
      name: item.name,
      ...(item.url ? { url: item.url } : {}),
      ...(item.note ? { note: cleanText(item.note) } : {}),
    })),
    approved: row.approvedAt !== null,
    createdAt: row.createdAt,
    strategy: {
      ...parsedPlan,
      summary: cleanText(parsedPlan.summary),
      pillars: parsedPlan.pillars.map((pillar) => {
        const cleanedWhy = pillar.why ? cleanFounderCopy(pillar.why) : "";
        return {
          ...pillar,
          ...(cleanedWhy ? { why: cleanedWhy } : { why: undefined }),
        };
      }),
      calendar: parsedPlan.calendar.map((entry) => {
        const cleanedBrief = entry.brief ? cleanFounderCopy(entry.brief) : "";
        const cleanedWhy = entry.why ? cleanFounderCopy(entry.why) : "";
        return {
          ...entry,
          ...(entry.brief !== undefined
            ? cleanedBrief
              ? { brief: cleanedBrief }
              : { brief: undefined }
            : {}),
          ...(entry.why !== undefined
            ? cleanedWhy
              ? { why: cleanedWhy }
              : { why: undefined }
            : {}),
        };
      }),
    },
  };
}
