import { notFound } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { readPlans } from "@/routes/v1/workspaces/calendar/read-marketing";
import { resolveBusinessName } from "@/services/cmo-admin-review.service";
import { LIVE_CUSO_WHERE } from "@/services/cmo-cuso.service";

const MAX_TEXT = 1200;
const MAX_ITEMS = 20;
/** The memory sections that hold what the customer told Cuso to always do. */
const RULE_SECTIONS = new Set(["decisions", "preferences"]);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown, max = MAX_TEXT): string | null {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, max)
    : null;
}

function texts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((item) => (typeof item === "string" && item.trim() ? [item] : []))
    .slice(0, MAX_ITEMS)
    .map((item) => item.trim().slice(0, 400));
}

/** The bullets under the memory's Decisions and Preferences headings. */
export function memoryRules(markdown: string): string[] {
  const rules: string[] = [];
  let inRules = false;
  for (const line of markdown.split("\n")) {
    const heading = line.match(/^#{2,3}\s+(.+?)\s*$/);
    if (heading) {
      inRules = RULE_SECTIONS.has(heading[1].toLowerCase());
      continue;
    }
    const bullet = line.match(/^\s*[-*]\s+(.+?)\s*$/);
    if (!inRules || !bullet) continue;
    if (bullet[1].toLowerCase() === "none") continue;
    rules.push(bullet[1].slice(0, 400));
    if (rules.length >= MAX_ITEMS) break;
  }
  return rules;
}

/**
 * What a reviewer needs beside a card: the brand's site and brief, the
 * month's goal, its voice, and the rules the customer gave Cuso. All of it
 * is what Cuso already keeps; nothing here is stored for the review.
 */
export async function readAdminCmoReviewBrand(projectId: string) {
  const [project, brain, strategy, bot] = await Promise.all([
    prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, name: true, websiteUrl: true, briefing: true },
    }),
    prisma.brandBrain.findUnique({
      where: { projectId },
      select: { body: true },
    }),
    prisma.marketingStrategy.findFirst({
      where: { projectId, approvedAt: { not: null } },
      select: { id: true, updatedAt: true },
    }),
    prisma.sokoBot.findFirst({
      where: { ...LIVE_CUSO_WHERE, projectId },
      select: { id: true, memoryVersion: true },
    }),
  ]);
  if (!project) throw notFound("Project not found");

  const [plans, memory] = await Promise.all([
    strategy ? readPlans([strategy]) : Promise.resolve(null),
    bot && bot.memoryVersion > 0
      ? prisma.sokoBotMemoryRevision.findUnique({
          where: {
            sokoBotId_version: {
              sokoBotId: bot.id,
              version: bot.memoryVersion,
            },
          },
          select: { markdown: true, createdAt: true },
        })
      : Promise.resolve(null),
  ]);
  const plan = strategy ? plans?.get(strategy.id) : null;
  const body = record(brain?.body);
  const voice = record(body.voice);

  return {
    projectId: project.id,
    businessName: resolveBusinessName(project),
    websiteUrl: project.websiteUrl,
    briefing: text(project.briefing),
    summary: text(body.summary),
    voice: {
      tone: text(voice.tone, 400),
      do: texts(voice.do),
      dont: texts(voice.dont),
      neverSay: texts(voice.neverSay),
    },
    strategy: plan
      ? {
          month: plan.month,
          summary: text(plan.summary) ?? "",
          goals: texts(plan.goals),
        }
      : null,
    rules: memory ? memoryRules(memory.markdown) : [],
    rulesUpdatedAt: memory?.createdAt ?? null,
  };
}
