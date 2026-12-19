import { Parser } from "htmlparser2";
import { isPrismaRecordNotFoundError } from "@/helpers/prisma";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import type { Cuso } from "@/services/cmo-cuso.service";
import { normalizeSeoUrl } from "@/services/project-seo-store";
import { updateSeoSuggestion } from "@/services/seo-impact-record";
import { latestCmoSeoAudit, pageCarriesText } from "./cmo-seo-audit.service";

/**
 * The text of one part of a page: its title, its description, or its
 * headings.
 */
export function pageElementText(
  html: string,
  element: "title" | "description" | "heading",
): string {
  const parts: string[] = [];
  let inside = 0;
  const wanted = (name: string) =>
    element === "title"
      ? name === "title"
      : element === "heading" && /^h[1-6]$/.test(name);
  const parser = new Parser(
    {
      onopentag(name, attributes) {
        if (wanted(name)) inside += 1;
        if (
          element === "description" &&
          name === "meta" &&
          attributes.name?.toLowerCase() === "description" &&
          attributes.content
        )
          parts.push(attributes.content, " ");
      },
      ontext(text) {
        if (inside > 0) parts.push(text);
      },
      onclosetag(name) {
        if (wanted(name) && inside > 0) {
          inside -= 1;
          parts.push(" ");
        }
      },
    },
    { decodeEntities: true },
  );
  parser.write(html);
  parser.end();
  return parts.join("").trim();
}

/**
 * Whether the page now carries the new text. With an element, only there:
 * a new title that a heading already says is not live yet.
 */
async function pageShowsText(
  pageUrl: string,
  text: string,
  element?: string | null,
): Promise<boolean> {
  const part =
    element === "title" || element === "description" || element === "heading"
      ? element
      : null;
  return (
    (await pageCarriesText(
      pageUrl,
      text,
      part ? (html) => pageElementText(html, part) : undefined,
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
 * knows the day it went live, so its effect is not measured from a guess.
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
        fixed = await pageShowsText(
          suggestion.pageUrl,
          suggestion.newText,
          suggestion.status === "approved" ? suggestion.element : null,
        );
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
    await updateSeoSuggestion({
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
        ...(fixed ? { status: "verified", verifiedAt: latest.observedAt } : {}),
      },
    }).catch((error: unknown) => {
      if (!isPrismaRecordNotFoundError(error)) throw error;
    });
  }
}

function auditRowIds(key: string): string[] {
  const rows = key.slice(key.lastIndexOf(":") + 1);
  return rows ? rows.split(",") : [];
}
