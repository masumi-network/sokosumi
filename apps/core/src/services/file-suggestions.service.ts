import {
  FileExtractionState,
  FileFieldOverrideDecision,
  FileIndexJobPipeline,
  FileLabelKind,
  FileMetadataProvenance,
  FileMetadataState,
} from "@sokosumi/database";

import { driveFolderPathFromSourceId } from "@sokosumi/utils";

import prisma from "@/lib/db/prisma";
import { createCoreLogger } from "@/lib/evlog";
import type { FileActor } from "@/lib/files/actor";
import {
  ensureEvidenceScope,
  resolveScopeEpoch,
} from "@/lib/files/evidence-scope";
import {
  completeFileIndexJob,
  deferFileIndexJob,
  failFileIndexJob,
  type LeasedFileIndexJob,
  leaseNextFileIndexJob,
} from "@/lib/files/index-jobs";
import { admitJevRequest, recordJevDispatch } from "@/lib/files/jev-admission";
import type { JevLabelEvaluator } from "@/lib/files/jev-client";
import {
  gatewayJevEvaluator,
  isJevConfigured,
  METADATA_LABEL_MIN_PROBABILITY,
} from "@/lib/files/jev-client";
import {
  buildJevLabelRequest,
  isJevRequestRejection,
  labelExcerptFromChunks,
  labelExcerptFromMetadata,
} from "@/lib/files/jev-request";
import { FILES_RANKING_MODEL } from "@/lib/files/jev-rubrics";
import { getJevScheduler } from "@/lib/files/jev-scheduler";

import {
  loadFileSuggestionVocabulary,
  type VocabularyTruncation,
} from "./file-vocabulary-allocation";

/**
 * Taxonomy and project suggestions.
 *
 * 1. Only existing workspace vocabulary can be suggested. A model never
 *    invents a label, and it never creates a project.
 * 2. A manual decision wins. A pinned field is skipped entirely, and a
 *    rejected label is never offered again for that revision.
 * 3. A suggestion carries an extracted span, never a made-up explanation. The
 *    span is the document's opening, NOT the passage that justifies that
 *    label: one call returns no per-label span.
 *
 * Suggestions are background work: they take the background share of the
 * provider quota and never borrow interactive capacity.
 */

export interface SuggestionRunOutcome {
  suggested: number;
  skipped: string | null;
  /**
   * Which kinds had labels that did not fit the shortlist window. Kinds only,
   * nothing about the request. Returned on every path that reaches the
   * allocation, not only success: the cap fires before the model is asked.
   */
  vocabularyTruncated?: VocabularyTruncation;
  /** Capacity refused the run; the job is back in the queue, unchanged. */
  deferred?: boolean;
  /**
   * A call was dispatched and not usefully answered. The job is FAILED and will
   * be retried; this is no verdict about the document.
   */
  failed?: boolean;
  /**
   * The workspace has no label vocabulary at all, as opposed to one the model
   * declined or the reader pinned.
   */
  noVocabulary?: boolean;
  /**
   * True when the file had no readable text and was judged on its name,
   * type, size, folder and project instead.
   */
  metadataOnly?: boolean;
  /** What the provider reported charging for this call, when it did. */
  costUsd?: number | null;
}

export async function runSuggestionJob(
  leased: LeasedFileIndexJob,
  dependencies: {
    evaluator?: JevLabelEvaluator;
    configured?: () => boolean;
  } = {},
): Promise<SuggestionRunOutcome> {
  const { job, leaseOwner } = leased;
  const configured = dependencies.configured ?? isJevConfigured;

  if (!configured()) {
    await completeFileIndexJob({ jobId: job.id, leaseOwner });
    return { suggested: 0, skipped: "model-disabled" };
  }

  const resource = await prisma.fileResource.findUnique({
    where: { id: job.resourceId },
    select: {
      id: true,
      workspaceId: true,
      displayName: true,
      mimeType: true,
      sizeBytes: true,
      sourceId: true,
      sourceProjectId: true,
      sourceKind: true,
      sourceScope: true,
      ownerUserId: true,
      ownerOrganizationId: true,
      contentRevision: true,
      tombstonedAt: true,
      versions: {
        where: { revision: job.contentRevision },
        select: {
          id: true,
          extractionState: true,
          chunks: {
            orderBy: { ordinal: "asc" },
            take: 3,
            select: { text: true, chunkId: true, anchor: true },
          },
        },
      },
    },
  });

  if (
    !resource ||
    resource.tombstonedAt ||
    resource.versions.length === 0 ||
    // Held back as unsafe. Nothing about it, not even its name, goes out.
    resource.versions[0].extractionState === FileExtractionState.QUARANTINED
  ) {
    await completeFileIndexJob({ jobId: job.id, leaseOwner });
    return { suggested: 0, skipped: "no-text" };
  }

  /**
   * Files with no text (video, archive, image) are judged on catalog metadata,
   * against a bar set for that thinner evidence.
   */
  const metadataOnly = resource.versions[0].chunks.length === 0;

  const scope = await ensureEvidenceScope({
    workspaceId: resource.workspaceId,
    sourceKind: resource.sourceKind,
    sourceScope: resource.sourceScope,
    sourceId: resource.ownerUserId ?? resource.ownerOrganizationId ?? "",
  });

  const overrides = await prisma.fileFieldOverride.findMany({
    where: { resourceId: resource.id, evidenceScopeId: scope.id },
    select: { field: true, labelId: true, decision: true },
  });

  const pinnedFields = new Set(
    overrides
      .filter((entry) => entry.decision === FileFieldOverrideDecision.PIN)
      .map((entry) => entry.field),
  );
  const rejectedLabelIds = new Set(
    overrides
      .filter(
        (entry) =>
          entry.decision === FileFieldOverrideDecision.REJECT && entry.labelId,
      )
      .map((entry) => entry.labelId as string),
  );

  const { vocabulary, allocation } = await loadFileSuggestionVocabulary(
    resource.workspaceId,
    rejectedLabelIds,
  );

  if (allocation.truncated !== "none") {
    // The only signal that a workspace has outgrown the window.
    // Suggestion runs in the cron or after a response: its own event.
    createCoreLogger({
      operation: "files_auto_tag",
      fileResource: { id: resource.id },
      workspace: { id: resource.workspaceId },
      labelVocabulary: {
        truncated: allocation.truncated,
        asked: allocation.categories + allocation.tags,
      },
    }).emit();
  }

  const shortlist = vocabulary.filter(
    (entry) =>
      !(
        entry.kind === FileLabelKind.CATEGORY && pinnedFields.has("category")
      ) && !(entry.kind === FileLabelKind.TAG && pinnedFields.has("tags")),
  );

  if (shortlist.length === 0) {
    /**
     * A workspace with no vocabulary (where every workspace starts) and one
     * whose vocabulary this reader pinned both land here; the count tells them
     * apart. The job completes either way.
     */
    const vocabularySize = await prisma.workspaceLabel.count({
      where: {
        workspaceId: resource.workspaceId,
        isTaskPreset: false,
        archivedAt: null,
        mergedIntoId: null,
      },
    });

    await completeFileIndexJob({ jobId: job.id, leaseOwner });

    if (vocabularySize === 0) {
      // Nothing seeds a default vocabulary, and this document is not
      // re-examined when a first label is created.
      createCoreLogger({
        operation: "files_auto_tag",
        fileResource: { id: resource.id },
        workspace: { id: resource.workspaceId },
        labelVocabulary: { size: 0 },
      }).emit();
      return {
        suggested: 0,
        skipped: "no-vocabulary",
        noVocabulary: true,
        vocabularyTruncated: allocation.truncated,
      };
    }

    // A vocabulary exists and the reader has pinned all of it.
    return {
      suggested: 0,
      skipped: "vocabulary-pinned",
      vocabularyTruncated: allocation.truncated,
    };
  }

  // Only as much of the document as the excerpt budget can carry.
  const excerpt = metadataOnly
    ? labelExcerptFromMetadata({
        displayName: resource.displayName,
        mimeType: resource.mimeType,
        sizeBytes: resource.sizeBytes,
        folderPath:
          resource.sourceKind === "DRIVE_UPLOAD"
            ? driveFolderPathFromSourceId(resource.sourceId)
            : null,
        projectName: resource.sourceProjectId
          ? ((
              await prisma.project.findUnique({
                where: { id: resource.sourceProjectId },
                select: { name: true },
              })
            )?.name ?? null)
          : null,
      })
    : labelExcerptFromChunks(resource.versions[0].chunks);

  const scheduler = getJevScheduler();
  const evaluator = dependencies.evaluator ?? gatewayJevEvaluator;
  const model = FILES_RANKING_MODEL;
  let suggested = 0;

  /**
   * One actor for both the epoch and the admission: `resolveScopeEpoch` hashes
   * `userId` and `organizationId`, so two different actors never match and
   * admission is always denied.
   */
  const workerActor: FileActor = {
    userId: resource.ownerUserId ?? "",
    organizationId: resource.ownerOrganizationId,
    kind: "worker",
  };

  /**
   * One request for the whole shortlist: one call per label exhausts the
   * background quota part-way through a document.
   *
   * The epoch is captured here, when the payload is built, for
   * `admitJevRequest` to compare. Do NOT rely on it to catch a revocation: no
   * source admits the `worker` actor in `SOURCE_ACTOR_CEILING`, so on this path
   * the epoch never changes, and `scopeVersion` is never advanced (see
   * `evidence-scope.ts`). Admitting `worker` is an authorization change.
   */
  const preparedEpoch = await resolveScopeEpoch({
    workspaceId: resource.workspaceId,
    actor: workerActor,
  });

  const request = buildJevLabelRequest({
    documentExcerpt: excerpt,
    vocabulary: shortlist.map((entry) => ({
      id: entry.id,
      name: entry.displayName,
      description: entry.description,
    })),
    projects: [],
  });
  if (isJevRequestRejection(request)) {
    await completeFileIndexJob({ jobId: job.id, leaseOwner });
    return {
      suggested: 0,
      skipped: "request-too-large",
      vocabularyTruncated: allocation.truncated,
    };
  }

  const decision = scheduler.tryAdmit({
    workspaceId: resource.workspaceId,
    workClass: "background",
    inputTokens: request.tokens,
  });
  if (!decision.admitted) {
    // Quota, not a verdict: deferring costs no attempt, failing would.
    await deferFileIndexJob({ jobId: job.id, leaseOwner });
    return {
      suggested: 0,
      skipped: `quota:${decision.reason}`,
      deferred: true,
      vocabularyTruncated: allocation.truncated,
    };
  }

  const admission = await admitJevRequest({
    workspaceId: resource.workspaceId,
    actor: workerActor,
    purpose: "label-suggest",
    payloadDigest: request.digest,
    inputTokens: request.tokens,
    model,
    preparedEpoch,
  });
  if (!admission) {
    // Local refusal, not a provider failure: give the slot back without
    // telling the breaker anything.
    scheduler.release();
    // Nor a verdict about the document: completing would never revisit it.
    await deferFileIndexJob({ jobId: job.id, leaseOwner });
    return {
      suggested: 0,
      skipped: "admission-denied",
      deferred: true,
      vocabularyTruncated: allocation.truncated,
    };
  }

  const verdict = await evaluator.evaluateLabels({
    request,
    // Ask exactly what was measured and charged.
    labels: request.askedLabels,
    ...(metadataOnly ? { minProbability: METADATA_LABEL_MIN_PROBABILITY } : {}),
  });
  scheduler.settle(verdict.ok ? "ok" : "failed");
  await recordJevDispatch({
    admissionId: admission.id,
    outcome: verdict.ok ? "scored" : (verdict.reason ?? "failed"),
    // Summed by the daily spend budget; see `recordJevDispatch`.
    costUsd: verdict.costUsd,
  });

  if (!verdict.ok) {
    /**
     * Failed, not completed: nothing re-leases a SUCCEEDED job or re-enqueues a
     * SUGGEST, so completing would leave the document unlabelled for good.
     * Failing gets the bounded retries.
     */
    await failFileIndexJob({
      jobId: job.id,
      leaseOwner,
      attempt: job.attempt,
      error: verdict.reason ?? "evaluation-failed",
    });
    return {
      suggested: 0,
      skipped: verdict.reason ?? "evaluation-failed",
      failed: true,
      metadataOnly,
      costUsd: costOf(verdict.costUsd),
      vocabularyTruncated: allocation.truncated,
    };
  }

  const chosen = new Set(verdict.chosen);
  const evidence = resource.versions[0].chunks[0] ?? null;

  for (const entry of shortlist) {
    if (!chosen.has(entry.id)) continue;

    await prisma.fileLabel.upsert({
      where: {
        resourceId_labelId_evidenceScopeId: {
          resourceId: resource.id,
          labelId: entry.id,
          evidenceScopeId: scope.id,
        },
      },
      create: {
        resourceId: resource.id,
        labelId: entry.id,
        state: FileMetadataState.SUGGESTED,
        provenance: FileMetadataProvenance.MODEL,
        evidenceScopeId: scope.id,
        evidenceDigest: request.digest,
        // The document's opening, not the passage supporting this label (rule 3).
        // Null for a file judged on metadata: never store a generated reason.
        evidenceSnippet: evidence ? evidence.text.slice(0, 240) : null,
        ...(evidence?.anchor != null
          ? { evidenceAnchor: evidence.anchor }
          : {}),
        contentRevision: resource.contentRevision,
        vocabularyVersion: entry.vocabularyVersion,
      },
      // An existing confirmed or rejected row is a decision. It stands.
      update: {},
    });
    suggested += 1;
  }

  await completeFileIndexJob({ jobId: job.id, leaseOwner });
  return {
    suggested,
    skipped: null,
    metadataOnly,
    costUsd: costOf(verdict.costUsd),
    vocabularyTruncated: allocation.truncated,
  };
}

function costOf(reported: string | null | undefined): number | null {
  if (reported === null || reported === undefined) return null;
  const value = Number(reported);
  return Number.isFinite(value) ? value : null;
}

export interface SuggestionSyncResult {
  processed: number;
  suggested: number;
  failed: number;
  /** Capacity refusals, put back untouched and not counted as `processed`. */
  deferred: number;
  /**
   * Documents in a workspace with no label vocabulary. Also counted as
   * processed, but not documents the model considered and declined.
   */
  noVocabulary: number;
  /** Documents whose vocabulary did not fit the shortlist window, by kind. */
  vocabularyTruncated: { tags: number; categories: number };
  /** Files labelled from their metadata because they had no readable text. */
  metadataOnly: number;
  /** Provider-reported spend for this run, summed. Unknown costs add nothing. */
  costUsd: number;
}

export async function processFileSuggestionJobs(input: {
  shouldContinue: () => boolean;
  maxJobs?: number;
  /** Same seam as `runSuggestionJob`, so a tick can be exercised. */
  dependencies?: {
    evaluator?: JevLabelEvaluator;
    configured?: () => boolean;
  };
}): Promise<SuggestionSyncResult> {
  const maxJobs = input.maxJobs ?? 10;
  const result: SuggestionSyncResult = {
    processed: 0,
    suggested: 0,
    failed: 0,
    deferred: 0,
    noVocabulary: 0,
    vocabularyTruncated: { tags: 0, categories: 0 },
    metadataOnly: 0,
    costUsd: 0,
  };

  // Bounded by jobs looked at: deferrals are not "processed", so a throttled
  // queue would otherwise walk the whole backlog in one tick.
  let visited = 0;
  while (visited < maxJobs && input.shouldContinue()) {
    visited += 1;
    const leased = await leaseNextFileIndexJob({
      pipeline: FileIndexJobPipeline.SUGGEST,
    });
    if (!leased) break;

    result.processed += 1;
    try {
      const outcome = await runSuggestionJob(leased, input.dependencies ?? {});
      result.suggested += outcome.suggested;
      if (outcome.metadataOnly) result.metadataOnly += 1;
      result.costUsd += outcome.costUsd ?? 0;
      if (outcome.deferred) {
        result.deferred += 1;
        // The loop carries on: the refusal may be this workspace's budget only,
        // and `runAfter` holds off the job just put back.
        result.processed -= 1;
      }
      if (outcome.failed) {
        result.failed += 1;
        result.processed -= 1;
      }
      if (outcome.noVocabulary) {
        // Counted, not subtracted: this document is processed and done.
        result.noVocabulary += 1;
      }
      if (
        outcome.vocabularyTruncated === "tags" ||
        outcome.vocabularyTruncated === "both"
      ) {
        result.vocabularyTruncated.tags += 1;
      }
      if (
        outcome.vocabularyTruncated === "categories" ||
        outcome.vocabularyTruncated === "both"
      ) {
        result.vocabularyTruncated.categories += 1;
      }
    } catch (error) {
      result.failed += 1;
      await failFileIndexJob({
        jobId: leased.job.id,
        leaseOwner: leased.leaseOwner,
        attempt: leased.job.attempt,
        error: error instanceof Error ? error.message : "suggestion failed",
      });
    }
  }

  if (result.processed + result.failed + result.deferred > 0) {
    emitAutoTagRun(result);
  }
  return result;
}

/**
 * One wide event per run that looked at anything: counts and spend only, never
 * a file name, a label or a byte of content. A quiet minute emits nothing.
 */
function emitAutoTagRun(result: SuggestionSyncResult): void {
  const log = createCoreLogger({ operation: "files_auto_tag" });
  log.set({
    processed: result.processed,
    suggested: result.suggested,
    failed: result.failed,
    deferred: result.deferred,
    noVocabulary: result.noVocabulary,
    metadataOnly: result.metadataOnly,
    costUsd: result.costUsd,
    vocabularyTruncatedTags: result.vocabularyTruncated.tags,
    vocabularyTruncatedCategories: result.vocabularyTruncated.categories,
  });
  log.emit();
}
