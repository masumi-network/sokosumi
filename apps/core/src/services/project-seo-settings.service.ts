import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  detectedSeoBrandTerms,
  uniqueSeoBrandTerms,
} from "@/lib/seo/site-traffic-brand";
import type { SeoActor } from "@/schemas/project-seo.schema";
import {
  saveSeoBrandTermsSchema,
  seoSettingsPayloadSchema,
} from "@/schemas/project-seo-traffic.schema";
import {
  commitSeoMutation,
  requireLockedSeoOwner,
  type SeoMutationHooks,
  seoOwnerData,
  seoOwnerWhere,
  sha256,
} from "./project-seo-store";

/** Settings rows are not evidence of a page: they cover no page and stay out of the evidence load. */
export const SEO_SETTINGS_KIND = "settings";

function seoSettingsWhere(actor: SeoActor) {
  return { ...seoOwnerWhere(actor), kind: SEO_SETTINGS_KIND, ownerId: null };
}
const NEWEST_FIRST = [{ createdAt: "desc" as const }, { id: "desc" as const }];

/**
 * Saves the whole brand term list. The same list as the current one writes nothing.
 * A new list replaces the old rows: nothing reads settings history, so only the
 * newest row is kept.
 */
export async function saveProjectSeoBrandTerms(
  actor: SeoActor,
  raw: unknown,
  hooks: SeoMutationHooks = {},
) {
  const input = saveSeoBrandTermsSchema.parse(raw);
  const payload = seoSettingsPayloadSchema.parse({
    version: 1,
    kind: SEO_SETTINGS_KIND,
    brandTerms: uniqueSeoBrandTerms(input.terms),
    recordedBy: actor.userId,
  });
  // The terms alone decide the hash: the same list saved by someone else is no change.
  const artifactHash = sha256(JSON.stringify(payload.brandTerms));
  return serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    await hooks.authorize?.(tx);
    const newest = await tx.projectSeoObservation.findFirst({
      where: seoSettingsWhere(actor),
      orderBy: NEWEST_FIRST,
    });
    if (newest?.artifactHash === artifactHash)
      return commitSeoMutation(tx, newest, hooks);
    const data: Prisma.InputJsonObject = payload;
    const result = await tx.projectSeoObservation.create({
      data: {
        ...seoOwnerData(actor),
        kind: SEO_SETTINGS_KIND,
        source: "user",
        // Saving A, then B, then A again must make A current, so every change is a new row.
        sourceKey: `settings:${randomUUID()}`,
        pageIds: [],
        artifactHash,
        payload: data,
        observedAt: new Date(),
      },
    });
    await tx.projectSeoObservation.deleteMany({
      where: { ...seoSettingsWhere(actor), id: { not: result.id } },
    });
    return commitSeoMutation(tx, result, hooks);
  }, "The brand terms changed. Please retry.");
}

export type SeoBrandTerms = { terms: string[]; source: "saved" | "detected" };

/**
 * The owner's saved brand terms, else the ones the newest site audit found, else none.
 * A saved empty list turns the split off: the detected terms do not come back.
 * A saved row this version cannot read gives none too: it may hold an empty list.
 */
export async function loadSeoBrandTerms(
  actor: SeoActor,
): Promise<SeoBrandTerms | undefined> {
  const row = await prisma.projectSeoObservation.findFirst({
    where: seoSettingsWhere(actor),
    orderBy: NEWEST_FIRST,
  });
  if (row) {
    const parsed = seoSettingsPayloadSchema.safeParse(row.payload);
    return parsed.success
      ? { terms: parsed.data.brandTerms, source: "saved" }
      : undefined;
  }
  const terms = await loadDetectedSeoBrandTerms(actor);
  return terms ? { terms, source: "detected" } : undefined;
}

/** The terms of the newest shared site audit that has any. Only the list is read, not the whole report. */
async function loadDetectedSeoBrandTerms(actor: SeoActor) {
  const owner =
    actor.owner.kind === "audit"
      ? PrismaRaw.sql`"auditId" = ${actor.owner.id}::uuid AND "projectId" IS NULL`
      : PrismaRaw.sql`"projectId" = ${actor.owner.id}::uuid AND "auditId" IS NULL`;
  const rows = await prisma.$queryRaw<{ terms: unknown }[]>`
    SELECT payload->'strategy'->'brandTerms' AS terms
    FROM ${sharedTable("project_seo_observation")}
    WHERE ${owner}
      AND "ownerId" IS NULL
      AND kind = 'audit_full'
      AND jsonb_typeof(payload->'strategy'->'brandTerms') = 'array'
    ORDER BY "observedAt" DESC, "createdAt" DESC, id DESC
    LIMIT 1
  `;
  return detectedSeoBrandTerms(rows[0]?.terms);
}
