import type { Prisma } from "@sokosumi/database";
import { isPrismaRecordNotFoundError } from "@/helpers/prisma";
import prisma from "@/lib/db/prisma";
import type { CmoSeoBrief } from "@/schemas/cmo-seo.schema";

import { pageEditKey } from "./cmo-seo-decisions";
import { normalizeSeoUrl } from "./project-seo-store";

export function pendingSeoReview(projectId: string) {
  return prisma.projectSeoSuggestion.findFirst({
    where: {
      projectId,
      source: "cuso",
      kind: "page_change",
      status: "open",
      newText: { not: null },
      currentText: { not: null },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, title: true },
  });
}

/** Keep deep links usable when newer entries have pushed the draft out of the first 100 rows. */
export async function includeLinkedSuggestions(
  projectId: string,
  suggestions: Prisma.ProjectSeoSuggestionGetPayload<object>[],
  brief?: CmoSeoBrief,
) {
  if (suggestions.length >= 100) {
    const review = await pendingSeoReview(projectId);
    const extra = [
      review?.id,
      ...(brief?.decisions.map((d) => d.suggestionId) ?? []),
    ].flatMap((id) =>
      id && !suggestions.some((row) => row.id === id) ? [id] : [],
    );
    if (extra.length)
      suggestions.push(
        ...(await prisma.projectSeoSuggestion.findMany({
          where: {
            projectId,
            id: { in: extra },
            status: "open",
            kind: { not: "idea" },
          },
        })),
      );
  }
}

/** A page edit may promote a current decision but cannot replace a missing or foreign suggestion. */
export async function findSuggestionForSave(
  projectId: string,
  id: string | undefined,
  kind: string,
  key: string,
  pageUrl?: string,
) {
  const select = {
    id: true,
    status: true,
    source: true,
    kind: true,
    key: true,
  } as const;
  if (id) {
    const named = await prisma.projectSeoSuggestion.findFirst({
      where: {
        id,
        projectId,
        kind: kind === "page_change" ? { in: ["page_change", "idea"] } : kind,
      },
      select,
    });
    if (named || kind === "page_change") return named;
  }
  if (kind === "page_change" && pageUrl) {
    // A promoted edit keeps the decision's key. A repeat without its id
    // must still find the owner's answer by the usual URL and title.
    const url = normalizeSeoUrl(pageUrl);
    const rows = await prisma.projectSeoSuggestion.findMany({
      where: {
        projectId,
        kind,
        OR: [{ key }, { pageUrl: url, key: { startsWith: "opportunity:" } }],
      },
      select: { ...select, title: true },
    });
    return rows.find(
      (row) => row.key === key || pageEditKey(url, row.title) === key,
    );
  }
  return prisma.projectSeoSuggestion.findUnique({
    where: { projectId_key: { projectId, key } },
    select,
  });
}

export async function updateOpenSuggestion(
  id: string,
  data: Prisma.ProjectSeoSuggestionUpdateInput,
) {
  try {
    return await prisma.projectSeoSuggestion.update({
      // The owner may have approved it since it was read: what they
      // said yes to is not rewritten under them.
      where: { id, status: "open" },
      data,
    });
  } catch (error) {
    if (!isPrismaRecordNotFoundError(error)) throw error;
    return null;
  }
}
