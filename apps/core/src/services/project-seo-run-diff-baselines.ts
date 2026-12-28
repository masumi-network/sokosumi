import { Prisma, type ProjectSeoObservation } from "@sokosumi/database";
import {
  type PublicSeoPayload,
  publicSeoPayloadSchema,
} from "@/helpers/project-seo-report";
import prisma from "@/lib/db/prisma";

/** Older checks of each kind loaded past a full evidence list: enough to find the check of the same Market. */
export const SEO_RUN_DIFF_BASELINES = 10;

/**
 * Checks older than a full evidence list, so the oldest checks in it still find the check to compare with. They feed
 * the comparison only: the timeline and the runs row show the evidence list alone.
 */
export async function loadSeoRunDiffBaselines(
  where: Prisma.ProjectSeoObservationWhereInput,
  evidence: ProjectSeoObservation[],
  limit: number,
) {
  /** Every loaded row's parse, null where unreadable: the rank history reads the same rows. */
  const reports = new Map<string, PublicSeoPayload | null>();
  const oldest = evidence.at(-1);
  if (evidence.length < limit || !oldest) return { baselines: [], reports };
  const loaded = new Set(evidence.map((row) => row.id));
  const kinds = [...new Set(evidence.map((row) => row.kind))].filter(
    (kind) => kind !== "page_change",
  );
  const groups = kinds.flatMap(
    (kind): Prisma.ProjectSeoObservationWhereInput[] =>
      kind === "audit_lite"
        ? [
            { kind, payload: { path: ["lightAudit"], equals: true } },
            { kind, payload: { path: ["lightAudit"], equals: Prisma.DbNull } },
          ]
        : [{ kind }],
  );
  const rows = await Promise.all(
    groups.map((group) =>
      prisma.projectSeoObservation.findMany({
        where: {
          ...where,
          ownerId: null,
          ...group,
          // A row the list holds would take a place a hidden check needs.
          id: { notIn: [...loaded] },
          // The same time as the oldest row: a row of that time can fall just outside the list.
          observedAt: { lte: oldest.observedAt },
        },
        orderBy: [
          { observedAt: "desc" },
          { createdAt: "desc" },
          { id: "desc" },
        ],
        take: SEO_RUN_DIFF_BASELINES,
      }),
    ),
  );
  const baselines = rows.flat().flatMap((row) => {
    // A base is optional: an unreadable older check leaves the comparison without it.
    const payload = publicSeoPayloadSchema.safeParse(row.payload).data ?? null;
    reports.set(row.id, payload);
    return payload ? [{ ...row, payload }] : [];
  });
  return { baselines, reports };
}
