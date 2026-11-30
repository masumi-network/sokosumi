import { conflict, forbidden } from "@/helpers/error";
import { publicSeoPayloadSchema } from "@/helpers/project-seo-report";
import { serializableTransaction } from "@/lib/db/transaction";
import { isConfiguredSeoExecutor } from "@/lib/seo/analysis-executor-config";
import {
  type AuthenticationContext,
  requireCoworkerAuthContext,
} from "@/middleware/auth";
import {
  SEO_TASK_CORRECTION_LIMIT,
  type SeoTaskCorrection,
  seoTaskCorrectionSchema,
} from "@/schemas/seo-task-corrections.schema";
import type { TaskWorkerContext } from "@/schemas/task-worker-context.schema";
import { normalizeSeoUrl, seoOwnerWhere } from "./project-seo-store";
import { seoFindingFingerprint } from "./seo-finding-fingerprint";
import {
  REVIEW_DISMISSAL_KIND,
  storedDismissalSchema,
} from "./seo-review-dismissals";
import { requireSeoTaskAuditContext } from "./seo-task-audit-context";

/** Receipts read per call. Many restores and re-dismissals of one finding stay inside it. */
const RECEIPT_READ_LIMIT = 200;

/**
 * The owner's shared finding dismissals for the running audit Task's audit or project, for the
 * configured SEO worker only. A receipt counts only while its public source finding still has
 * the fingerprint it was dismissed on. A restore deletes the receipt, so it is gone here too.
 */
export async function readSeoTaskCorrections(
  auth: AuthenticationContext,
  taskId: string,
  expected: TaskWorkerContext,
) {
  const coworker = requireCoworkerAuthContext(auth);
  if (!isConfiguredSeoExecutor(coworker, expected))
    throw forbidden(
      "Only the configured SEO worker can read owner corrections",
    );
  return serializableTransaction(async (tx) => {
    const { actor, task, analysis, pageUrls } =
      await requireSeoTaskAuditContext(auth, taskId, expected, tx);
    if (task.status !== "RUNNING")
      throw conflict("Owner corrections are read for a running audit Task");
    const receipts = await tx.projectSeoObservation.findMany({
      where: {
        ...seoOwnerWhere(actor),
        kind: REVIEW_DISMISSAL_KIND,
        ownerId: null,
        visibility: "SHARED",
      },
      orderBy: [{ observedAt: "desc" }, { id: "desc" }],
      take: RECEIPT_READ_LIMIT,
      select: { payload: true },
    });
    const dismissals = receipts.flatMap(({ payload }) => {
      const stored = storedDismissalSchema.safeParse(payload).data;
      return stored?.kind === "finding" && stored.fingerprint ? [stored] : [];
    });
    if (!dismissals.length)
      return { version: 1 as const, taskId, corrections: [] };
    const sources = await tx.projectSeoObservation.findMany({
      where: {
        ...seoOwnerWhere(actor),
        id: { in: [...new Set(dismissals.map((item) => item.observationId))] },
        ownerId: null,
        pageIds: { hasSome: analysis.pageIds },
      },
      select: { id: true, kind: true, source: true, payload: true },
    });
    const byId = new Map(sources.map((row) => [row.id, row]));
    const approvedPages = new Set(pageUrls.map(normalizeSeoUrl));
    const seen = new Set<string>();
    const corrections: SeoTaskCorrection[] = [];
    for (const dismissal of dismissals) {
      if (corrections.length >= SEO_TASK_CORRECTION_LIMIT) break;
      const row = byId.get(dismissal.observationId);
      const data = row && publicSeoPayloadSchema.safeParse(row.payload).data;
      const finding = data?.findings.find(
        (item) => `${row!.id}:${item.id}` === dismissal.targetId,
      );
      const findingPage = finding && normalizeSeoUrl(finding.pageUrl);
      // Only the first page's market is known on an older stored site report.
      const marketPages = data?.marketPageUrls ?? data?.pageUrls.slice(0, 1);
      if (
        !row ||
        !data ||
        !finding ||
        !findingPage ||
        !approvedPages.has(findingPage) ||
        !marketPages?.some((url) => normalizeSeoUrl(url) === findingPage)
      )
        continue;
      const report = {
        kind: row.kind,
        source: row.source,
        countryCode: data.countryCode || null,
        languageCode: data.languageCode || null,
        rulebookVersion: data.rulebookVersion,
      };
      const fingerprint = seoFindingFingerprint(finding, report);
      if (
        !fingerprint ||
        fingerprint !== dismissal.fingerprint ||
        seen.has(fingerprint)
      )
        continue;
      seen.add(fingerprint);
      const parsed = seoTaskCorrectionSchema.safeParse({
        rowId: finding.rowId,
        pageUrl: finding.pageUrl,
        device: finding.device,
        title: finding.title,
        severity: finding.severity,
        evidence: finding.evidence,
        countryCode: data.countryCode,
        languageCode: data.languageCode,
        rulebookVersion: data.rulebookVersion,
        ...(dismissal.reason && { reason: dismissal.reason }),
      });
      // A finding too large to send whole is left out. A cut copy would never match.
      if (parsed.success) corrections.push(parsed.data);
    }
    return { version: 1 as const, taskId, corrections };
  }, "Owner corrections changed while they were read. Try again.");
}
