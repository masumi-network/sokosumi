import { Parser } from "htmlparser2";
import { isPrismaRecordNotFoundError } from "@/helpers/prisma";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import type { Cuso } from "@/services/cmo-cuso.service";
import { normalizeSeoUrl } from "@/services/project-seo-store";
import { updateSeoSuggestion } from "@/services/seo-impact-record";
import { latestCmoSeoAudit, pageCarriesText } from "./cmo-seo-audit.service";
import { tellSenderChangesLive } from "./cmo-seo-builder.service";

/**
 * One part of a page, each occurrence on its own: the document's title (the
 * first one, not a drawing's), its description, or each heading.
 */
export function pageElementTexts(
  html: string,
  element: "title" | "description" | "heading" | "h1",
): string[] {
  const found: string[] = [];
  let open: string[] | null = null;
  const wanted = (name: string) =>
    element === "title"
      ? name === "title"
      : element === "h1"
        ? name === "h1"
        : element === "heading" && /^h[1-6]$/.test(name);
  const parser = new Parser(
    {
      onopentag(name, attributes) {
        if (wanted(name) && !open) open = [];
        if (
          element === "description" &&
          name === "meta" &&
          attributes.name?.toLowerCase() === "description" &&
          attributes.content
        )
          found.push(attributes.content);
      },
      ontext(text) {
        open?.push(text);
      },
      onclosetag(name) {
        if (wanted(name) && open) {
          found.push(open.join("").trim());
          open = null;
        }
      },
    },
    { decodeEntities: true },
  );
  parser.write(html);
  parser.end();
  return element === "title" ? found.slice(0, 1) : found;
}

/**
 * Whether the page now carries the new text, in the part it is for: a new
 * title that a heading already says is not live yet. Text with no part
 * named may stand anywhere on the page.
 */
async function pageShowsText(
  pageUrl: string,
  text: string,
  element?: "title" | "description" | "heading",
): Promise<boolean> {
  return (
    (await pageCarriesText(
      pageUrl,
      text,
      element ? (html) => pageElementTexts(html, element) : undefined,
    )) === true
  );
}

/**
 * After each weekly audit, the page changes the owner marked done are
 * checked: an audit's own finding counts as fixed once the audit ran its
 * check on the page and it passed (a check it could not run confirms
 * nothing); a change Cuso wrote counts once its new text is on the page.
 * A change the owner approved is checked the same way, so one that went
 * live with nobody marking it done is found: by an audit that ran after the
 * approval, and for a title, description or heading only in that part of
 * the page, where the text was not before. It keeps no done time: nobody
 * marked the day. Its effect is measured from the two times it went live
 * between: the last check that did not find it (or the approval) and this
 * audit. The member who sent the builder the link hears that they are live.
 */
export async function verifyCmoSeoChanges(cuso: Cuso): Promise<void> {
  const latest = await latestCmoSeoAudit(cuso.projectId);
  if (!latest) return;
  const done = await prisma.projectSeoSuggestion.findMany({
    where: {
      projectId: cuso.projectId,
      kind: "page_change",
      AND: [
        {
          OR: [
            { status: "done", doneAt: { lt: latest.observedAt } },
            { status: "approved", updatedAt: { lt: latest.observedAt } },
          ],
        },
        { OR: [{ checkedAt: null }, { checkedAt: { lt: latest.observedAt } }] },
      ],
    },
  });
  const firing = new Set(
    latest.payload.findings.map(
      (finding) => `${finding.rowId}|${normalizeSeoUrl(finding.pageUrl)}`,
    ),
  );
  const passed = new Set<string>();
  for (const check of latest.payload.checks) {
    const key = `${check.rowId}|${normalizeSeoUrl(check.pageUrl)}`;
    if (check.result === "pass") passed.add(key);
    else if (check.result === "fired") firing.add(key);
  }
  let foundLive = 0;
  for (const suggestion of done) {
    let fixed = false;
    try {
      if (suggestion.source === "audit") {
        const rowIds = auditRowIds(suggestion.key);
        fixed =
          !!suggestion.pageUrl &&
          rowIds.length > 0 &&
          rowIds.every((rowId) => {
            const key = `${rowId}|${normalizeSeoUrl(suggestion.pageUrl!)}`;
            return passed.has(key) && !firing.has(key);
          });
      } else if (suggestion.pageUrl && suggestion.newText) {
        const { element } = suggestion;
        // An approved change is only found live where it belongs. One whose
        // page Core could not read when it was saved names no part: that
        // one waits for the owner to say it is done.
        if (suggestion.status !== "approved")
          fixed = await pageShowsText(suggestion.pageUrl, suggestion.newText);
        else if (
          element === "title" ||
          element === "description" ||
          element === "heading"
        )
          fixed = await pageShowsText(
            suggestion.pageUrl,
            suggestion.newText,
            element,
          );
        else if (element === "text")
          fixed = await pageShowsText(suggestion.pageUrl, suggestion.newText);
      }
    } catch (error) {
      recordCoreWarning(
        { operation: "cmo_seo_verify", sokoBot: { id: cuso.sokoBotId } },
        {
          message: "Checking a done page change failed",
          why: "The page could not be read",
          fix: "The next weekly audit checks it again.",
        },
        { failure: messageSafeErrorFields(error) },
      );
    }
    const found = fixed && suggestion.status === "approved";
    const updated = await updateSeoSuggestion(
      {
        // Only the change it checked: an owner who reopened or redid it since
        // keeps that write, and the next audit checks the new one. A newer
        // audit's check that ran meanwhile stands.
        where: {
          id: suggestion.id,
          status: suggestion.status,
          doneAt: suggestion.doneAt,
          updatedAt: suggestion.updatedAt,
          OR: [{ checkedAt: null }, { checkedAt: { lt: latest.observedAt } }],
        },
        data: {
          checkedAt: latest.observedAt,
          ...(fixed
            ? { status: "verified", verifiedAt: latest.observedAt }
            : {}),
        },
      },
      undefined,
      found
        ? {
            earliest: suggestion.checkedAt ?? suggestion.updatedAt,
            latest: latest.observedAt,
          }
        : undefined,
    ).catch((error: unknown) => {
      if (!isPrismaRecordNotFoundError(error)) throw error;
      return null;
    });
    if (found && updated) foundLive += 1;
  }
  if (foundLive === 0) return;
  // The page shows them either way: a failed email never fails the check.
  try {
    await tellSenderChangesLive(cuso, foundLive, latest.id);
  } catch (error) {
    recordCoreWarning(
      { operation: "cmo_seo_verify", sokoBot: { id: cuso.sokoBotId } },
      {
        message: "Telling the owner that approved changes are live failed",
        why: "The email could not be sent",
        fix: "The SEO page shows the changes as live.",
      },
      { failure: messageSafeErrorFields(error) },
    );
  }
}

function auditRowIds(key: string): string[] {
  const rows = key.slice(key.lastIndexOf(":") + 1);
  return rows ? rows.split(",") : [];
}
