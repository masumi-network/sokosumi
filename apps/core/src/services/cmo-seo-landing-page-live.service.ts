import { Prisma } from "@sokosumi/database";
import { ssrfSafeFetch } from "@sokosumi/net";
import { cmoSearchAdSchema } from "@sokosumi/soko-bot";
import { isPrismaRecordNotFoundError } from "@/helpers/prisma";
import prisma from "@/lib/db/prisma";
import type { CmoSeoSuggestion } from "@/schemas/cmo-seo.schema";
import {
  CmoConflictError,
  CmoNotFoundError,
  type CusoTarget,
  requireCuso,
} from "@/services/cmo-cuso.service";
import { sameHost, toSuggestion } from "@/services/cmo-seo.service";
import { normalizeKeyword } from "@/services/cmo-seo-research.service";
import { approvedMarketingStrategy } from "@/services/marketing-strategy.service";
import { updateSeoSuggestion } from "@/services/seo-impact-record";
import { pageText } from "./cmo-seo-page-text";
import { normalizeSeoUrl } from "./project-seo-store";
import { seoHistorySiteKey } from "./seo-task-plan-history-projection";

/** A title or a link in navigation does not prove that the article is published. */
export function articleMatches(draft: string, html: string) {
  const visible = pageText(html, true);
  const text = draft
    .replace(/^#{1,6}\s+.*$/gm, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_\x60]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  const segments = new Intl.Segmenter(undefined, { granularity: "word" });
  const words = Array.from(segments.segment(text)).filter((w) => w.isWordLike);
  if (words.length < 20) return false;
  const sample = (start: number) => {
    const end = words[start + 9]!;
    return text.slice(words[start]!.index, end.index + end.segment.length);
  };
  // Two distinct passages in reading order, one from each end of the draft.
  const margin = Math.min(
    Math.floor(words.length / 4),
    Math.floor(words.length / 2) - 10,
  );
  for (let i = 0; i <= margin; i += 5) {
    const first = sample(i);
    const at = visible.indexOf(first);
    if (at < 0) continue;
    for (let j = 0; j <= margin; j += 5) {
      const last = sample(words.length - 10 - j);
      if (first !== last && visible.includes(last, at + first.length))
        return true;
    }
    return false;
  }
  return false;
}

async function verifyArticle(
  cuso: { projectId: string; websiteUrl: string },
  row: {
    id: string;
    draft: string | null;
    status: string;
    pageUrl: string | null;
    updatedAt: Date;
  },
  input: string,
  now: Date,
) {
  const site = seoHistorySiteKey(cuso.websiteUrl);
  const parsed = URL.parse(input);
  if (
    !parsed ||
    !site ||
    seoHistorySiteKey(input) !== site ||
    parsed.search ||
    parsed.username ||
    parsed.password
  )
    throw new CmoConflictError(
      "Use the article’s address on your own site without tracking parameters.",
    );
  const url = normalizeSeoUrl(input);
  if (row.status === "verified" && row.pageUrl === url) return;
  if (
    !row.draft ||
    (row.status !== "open" && !(row.status === "done" && !row.pageUrl))
  )
    throw new CmoConflictError("Reopen the draft before changing its address.");
  const response = await ssrfSafeFetch(url, {
    redirect: "manual",
    maxResponseBytes: 2 * 1024 * 1024,
    signal: AbortSignal.timeout(15000),
  }).catch(() => null);
  if (!response?.ok || !articleMatches(row.draft, await response.text()))
    throw new CmoConflictError(
      "I couldn’t confirm the article at this address. Paste the final public URL and check that the draft is live.",
    );
  try {
    return await updateSeoSuggestion({
      where: {
        id: row.id,
        projectId: cuso.projectId,
        kind: "article",
        updatedAt: row.updatedAt,
        status: row.status,
      },
      data: {
        pageUrl: url,
        status: "verified",
        doneAt: now,
        checkedAt: now,
        verifiedAt: now,
      },
    });
  } catch (error) {
    if (isPrismaRecordNotFoundError(error))
      throw new CmoConflictError(
        "The draft changed during verification. Read it again.",
      );
    throw error;
  }
}

/**
 * The owner published a landing page: it is done at that address, and every
 * search ad on its search that is not launched yet sends people there. A
 * launched ad keeps its address; changing a running campaign stays a
 * deliberate step.
 */
export async function markCmoLandingPageLive(
  target: CusoTarget,
  id: string,
  url: string,
  now: Date = new Date(),
): Promise<{
  page: CmoSeoSuggestion;
  adsUpdated: number;
  adsLaunched: number;
}> {
  const cuso = await requireCuso(target);
  const row = await prisma.projectSeoSuggestion.findFirst({
    where: {
      id,
      projectId: cuso.projectId,
      kind: { in: ["landing_page", "article"] },
    },
  });
  if (!row) throw new CmoNotFoundError("Landing page not found");
  if (row.kind === "article") {
    const verified = await verifyArticle(cuso, row, url, now);
    return {
      page: toSuggestion(verified ?? row),
      adsUpdated: 0,
      adsLaunched: 0,
    };
  }
  if (!sameHost(url, cuso.websiteUrl))
    throw new CmoConflictError(
      `That address is not on ${new URL(cuso.websiteUrl).hostname}. Paste the page's address on your own site.`,
    );
  const search = normalizeKeyword(row.keyword ?? "");
  const approved = await approvedMarketingStrategy(cuso.projectId);
  const ads = approved
    ? (
        await prisma.marketingStrategyFile.findMany({
          where: {
            marketingStrategyId: approved.id,
            searchAd: { not: Prisma.DbNull },
          },
          select: { id: true, searchAd: true, adCampaignId: true },
        })
      ).flatMap((file) => {
        const ad = cmoSearchAdSchema.safeParse(file.searchAd);
        return ad.success &&
          ad.data.keywords.some(
            (keyword) => normalizeKeyword(keyword) === search,
          )
          ? [{ ...file, ad: ad.data }]
          : [];
      })
    : [];
  const waiting = ads.filter((file) => !file.adCampaignId);
  const page = await prisma.$transaction(async (tx) => {
    const page = await updateSeoSuggestion(
      {
        where: { id },
        data: { pageUrl: url, status: "done", doneAt: now },
      },
      tx,
    );
    for (const file of waiting)
      await tx.marketingStrategyFile.update({
        where: { id: file.id },
        data: { searchAd: { ...file.ad, finalUrl: url } },
      });
    return page;
  });
  return {
    page: toSuggestion(page),
    adsUpdated: waiting.length,
    adsLaunched: ads.length - waiting.length,
  };
}
