import { isPrismaRecordNotFoundError } from "@/helpers/prisma";
import prisma from "@/lib/db/prisma";
import type { CmoSeoSuggestion } from "@/schemas/cmo-seo.schema";
import {
  CmoConflictError,
  CmoNotFoundError,
  type CusoTarget,
  requireCuso,
} from "@/services/cmo-cuso.service";
import { toSuggestion } from "@/services/cmo-seo.service";
import { updateSeoSuggestion } from "@/services/seo-impact-record";

/** A write that lost a race reads the row again: one retry covers one concurrent writer. */
const STATUS_WRITE_ATTEMPTS = 3;

export async function setCmoSeoSuggestionStatus(
  target: CusoTarget,
  id: string,
  status: "open" | "approved" | "done" | "dismissed",
  now: Date = new Date(),
  /** With approved: the new text the owner read. */
  seenNewText?: string | null,
): Promise<CmoSeoSuggestion> {
  const cuso = await requireCuso(target);
  for (let attempt = 1; ; attempt += 1) {
    const row = await prisma.projectSeoSuggestion.findFirst({
      where: { id, projectId: cuso.projectId },
    });
    if (!row) throw new CmoNotFoundError("Suggestion not found");
    // Only a change to a page waits on a builder. An approved article could
    // not be drafted, and Cuso would read an approved landing page as live.
    if (status === "approved" && row.kind !== "page_change")
      throw new CmoConflictError("Only a page change can be approved");
    // Cuso may have rewritten it since the owner's page loaded: a yes only
    // counts for the wording the owner read, also when another tab already
    // said yes to the new one.
    if (
      status === "approved" &&
      (row.status === "open" || row.status === "approved") &&
      (seenNewText ?? null) !== row.newText
    )
      throw new CmoConflictError(
        "The wording changed. Read it again, then approve it.",
      );
    if (row.kind === "idea" && status === "done")
      throw new CmoConflictError(
        "An idea cannot be marked as a completed change.",
      );
    // A retried request changes nothing: a second done would record a second
    // change. Done on a verified change asks for a new check and records it,
    // unless a done that won the race was verified since. A change found
    // live while only approved has no done time, so its done is still new.
    // Approving what is already done changes nothing too: a stale page
    // would take the done time away.
    if (
      row.status === status ||
      (row.kind === "article" &&
        row.status === "verified" &&
        status === "done") ||
      (attempt > 1 &&
        status === "done" &&
        row.status === "verified" &&
        row.doneAt !== null) ||
      (status === "approved" &&
        (row.status === "done" || row.status === "verified"))
    )
      return toSuggestion(row);
    try {
      return toSuggestion(
        await updateSeoSuggestion({
          // Only from the change read above: of two requests at once, one
          // writes, and a newer done that was verified since is no match.
          where: {
            id,
            status: row.status,
            doneAt: row.doneAt,
            ...(status === "approved" ? { newText: row.newText } : {}),
          },
          data: {
            ...(row.kind === "article" && { pageUrl: null }),
            status,
            doneAt: status === "done" ? now : null,
            checkedAt: null,
            verifiedAt: null,
          },
        }),
      );
    } catch (error) {
      if (!isPrismaRecordNotFoundError(error)) throw error;
      if (attempt === STATUS_WRITE_ATTEMPTS)
        throw new CmoConflictError(
          "The suggestion changed while it was saved. Try again.",
        );
    }
  }
}

/**
 * The owner's own wording for a page change that waits on their yes. Only
 * while it is open, and only over the wording they read: Cuso may have
 * rewritten it since their page loaded.
 */
export async function setCmoSeoSuggestionText(
  target: CusoTarget,
  id: string,
  newText: string,
  seenNewText: string,
): Promise<CmoSeoSuggestion> {
  const cuso = await requireCuso(target);
  const where = { id, projectId: cuso.projectId };
  const { count } = await prisma.projectSeoSuggestion.updateMany({
    where: {
      ...where,
      kind: "page_change",
      status: "open",
      newText: seenNewText,
    },
    data: { newText },
  });
  const row = await prisma.projectSeoSuggestion.findFirst({ where });
  if (!row) throw new CmoNotFoundError("Suggestion not found");
  if (count === 0 && row.newText !== newText)
    throw new CmoConflictError(
      row.status === "open" && row.kind === "page_change"
        ? "The wording changed. Read it again, then change it."
        : "Only a change that waits on your OK can be reworded",
    );
  return toSuggestion(row);
}
