import { type Prisma, TaskStatus } from "@sokosumi/database";
import { parseTaskRef } from "@sokosumi/utils";
import { plainExcerpt } from "@/helpers/job-digest";
import { escapeLikeText } from "@/helpers/query-params";
import { taskDescriptionMatches } from "@/helpers/seo-audit-search-hits";
import prisma from "@/lib/db/prisma";
import { resolveTaskRefToId } from "./task-ref";

type ReadPage = (
  where: Prisma.TaskWhereInput,
  take: number,
  cursor?: string,
) => PromiseLike<{ id: string }[]>;

const RESULT_MATCH_LENGTH = 160;
// Short, so the match shows within a card's two lines and a list row's one.
const RESULT_MATCH_LEAD = 20;
const RESULT_MATCH_WORD_SNAP = 12;

/**
 * Text around the first match, so a hit found only in a result shows why.
 * Plain text when the match survives removing Markdown; the raw text when
 * it sat in markup (a link target, a code block), so it stays in view.
 */
export function resultMatchExcerpt(comment: string, search: string): string {
  const needle = search.toLowerCase();
  const stripped = plainExcerpt(comment, Number.POSITIVE_INFINITY);
  const plain = (
    stripped.toLowerCase().includes(needle) ? stripped : comment
  ).replace(/\s+/g, " ");
  const at = plain.toLowerCase().indexOf(needle);
  let start = Math.max(0, at - RESULT_MATCH_LEAD);
  // Begin at the start of a word, unless that word is long (a link).
  const wordStart = plain.lastIndexOf(" ", start) + 1;
  if (start - wordStart <= RESULT_MATCH_WORD_SNAP) start = wordStart;
  const end = start + RESULT_MATCH_LENGTH;
  return `${start > 0 ? "…" : ""}${plain.slice(start, end).trim()}${end < plain.length ? "…" : ""}`;
}

/**
 * Read the chosen sort within each rank, including when a page spans ranks:
 * name or identifier, then tag or description, then a done comment (the
 * result). Rows found only by their result come with an excerpt.
 */
export async function prepareTaskListSearch({
  search,
  workspaceId,
  where,
  readPage,
  rawReaderCoworkerId,
}: {
  search: string;
  workspaceId?: string;
  /** The Coworker that reads raw descriptions of its own Tasks (see `taskDescriptionMatches`). */
  rawReaderCoworkerId?: string | null;
  where: Prisma.TaskWhereInput;
  readPage: ReadPage;
}) {
  const text = {
    contains: escapeLikeText(search),
    mode: "insensitive",
  } as const;
  const ref = parseTaskRef(search);
  // Both lookups are independent, so neither waits for the other.
  const [refId, [descriptionMatch]] = await Promise.all([
    ref?.kind === "identifier" && workspaceId
      ? resolveTaskRefToId(search, workspaceId, prisma)
      : null,
    // A hit inside a full audit's hidden `seo_audit` line is no hit for this reader.
    taskDescriptionMatches([text.contains], where, { rawReaderCoworkerId }),
  ]);
  const primaryMatches: Prisma.TaskWhereInput[] = [{ name: text }];
  if (ref?.kind === "id") primaryMatches.push({ id: ref.id.toLowerCase() });
  if (ref?.kind === "identifier") {
    if (workspaceId) {
      // A current identifier, retired prefix or former number finds the same
      // Task as its URL. The list's access predicate still applies.
      if (refId !== null && refId !== search)
        primaryMatches.push({ id: refId });
    } else {
      primaryMatches.push({
        projectId: { not: null },
        number: { equals: ref.number, not: null },
        project: { identifier: ref.prefix },
      });
    }
  }

  const primary = { OR: primaryMatches };
  const secondary: Prisma.TaskWhereInput = {
    OR: [
      descriptionMatch,
      { workspaceTags: { some: { label: { displayName: text } } } },
      { visibleTopics: { some: { topicId: text } } },
    ],
  };
  const result: Prisma.TaskWhereInput = {
    events: { some: { status: TaskStatus.COMPLETED, comment: text } },
  };
  const ranks = [primary, secondary, result].map(
    (match, rank, matches): Prisma.TaskWhereInput => ({
      AND: [
        where,
        match,
        ...matches.slice(0, rank).map((earlier) => ({ NOT: earlier })),
      ],
    }),
  );
  const resultRank = ranks.length - 1;
  const resultIds = new Set<string>();
  async function read(take: number, cursor: string | undefined) {
    let rank = 0;
    if (cursor) {
      while (
        rank < resultRank &&
        !(await prisma.task.findFirst({
          where: { AND: [ranks[rank], { id: cursor }] },
          select: { id: true },
        }))
      )
        rank++;
    }
    // A rare term fills no page, so every rank gets read. Reading them side by side costs
    // the slowest rank, not their sum. Each rank keeps only what the earlier ones left room for.
    const pages = await Promise.all(
      ranks
        .slice(rank)
        .map((match, offset) =>
          readPage(match, take, offset === 0 ? cursor : undefined),
        ),
    );
    const rows: { id: string }[] = [];
    for (const [offset, page] of pages.entries()) {
      if (rows.length >= take) break;
      const kept = page.slice(0, take - rows.length);
      if (rank + offset === resultRank)
        for (const row of kept) resultIds.add(row.id);
      rows.push(...kept);
    }
    return rows;
  }
  async function readResultMatches(pageIds: string[]) {
    const matches = new Map<string, string>();
    const ids = pageIds.filter((id) => resultIds.has(id));
    if (ids.length === 0) return matches;
    const events = await prisma.taskEvent.findMany({
      where: {
        taskId: { in: ids },
        status: TaskStatus.COMPLETED,
        comment: text,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { taskId: true, comment: true },
    });
    for (const { taskId, comment } of events)
      if (comment && !matches.has(taskId))
        matches.set(taskId, resultMatchExcerpt(comment, search));
    return matches;
  }

  return {
    read,
    count: () =>
      prisma.task.count({
        where: { AND: [where, { OR: [primary, secondary, result] }] },
      }),
    readResultMatches,
  };
}
