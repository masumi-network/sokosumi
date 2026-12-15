import { createCoreLogger } from "@/lib/evlog";
import type { FileActor } from "@/lib/files/actor";
import {
  admitJevRequest,
  isAdmissionDispatchable,
  recordJevDispatch,
} from "@/lib/files/jev-admission";
import type { JevEvaluator } from "@/lib/files/jev-client";
import { gatewayJevEvaluator, isJevConfigured } from "@/lib/files/jev-client";
import {
  buildJevRelatedPairRequest,
  buildJevSearchPairRequest,
  isJevRequestRejection,
} from "@/lib/files/jev-request";
import { FILES_RANKING_MODEL } from "@/lib/files/jev-rubrics";
import type { JevWorkClass } from "@/lib/files/jev-scheduler";
import {
  getJevScheduler,
  PER_QUERY_MAX_CONCURRENT,
  RANK_DEADLINE_MS,
} from "@/lib/files/jev-scheduler";
import type { FileCandidate } from "@/lib/files/retrieval";

/**
 * The bounded reordering stage.
 *
 * It is all-or-nothing on purpose. If any pair is missing, invalid, denied
 * or late, the *whole* original fused order is returned — a half-scored list
 * would mix two scales and read as a worse ranking than either.
 *
 * Exact filename matches are protected in code, above this stage. Nothing a
 * model returns can move them.
 */

/**
 * Only the head of the window is worth a paid call, and re-ranking is one wave
 * deep on purpose: `RANK_DEADLINE_MS` covers all waves together and the result
 * is all-or-nothing, so a later wave is paid for and then thrown away.
 */
export const SEARCH_RERANK_CANDIDATES = 6;
const RELATED_RERANK_CANDIDATES = 6;

export type RankingMode = "deterministic" | "model";

export interface RankingOutcome {
  candidates: FileCandidate[];
  mode: RankingMode;
  /** Why the model stage did not apply, for logs and the honest UI copy. */
  fallbackReason: string | null;
  evaluated: number;
}

/**
 * The same answer, as something safe to put in an API response.
 *
 * `fallbackReason` is an internal string. It carries provider detail —
 * `evaluation:status-429`, `provider-options-rejected` — and it is open:
 * new causes appear as new strings. Neither belongs in a payload a caller
 * parses.
 *
 * This is the closed vocabulary that goes out instead. Five values, chosen
 * so the questions an operator actually asks are answerable and nothing
 * else is: is the feature off, was there anything to rank, did we run out
 * of allowance, did we run out of time, or did the provider fail.
 *
 * Notably absent: which provider, which status code, how much has been
 * spent, how much is left. "A cap fired" is the whole of what a caller
 * needs and the whole of what they get.
 */
export type RankingFallback =
  | "disabled"
  | "not-applicable"
  | "capacity"
  | "timeout"
  | "provider-error";

/**
 * Map the internal reason onto the vocabulary above, so a caller can see why
 * the order is deterministic without log access.
 *
 * The default is `provider-error` rather than "unknown": an unmapped reason is
 * a cause added upstream, and those come from the evaluation path.
 */
export function publicRankingFallback(
  reason: string | null,
): RankingFallback | null {
  if (reason === null) return null;
  if (reason === "model-disabled") return "disabled";
  // Nothing to order: one candidate, or an exact filename match that
  // already decides the head. Not a failure, and it should not read as one.
  if (reason === "single-candidate" || reason === "exact-match-head") {
    return "not-applicable";
  }
  // Every local refusal. Rate ceilings, concurrency, the daily token
  // budget and the daily spend budget all arrive here as one denial, and
  // the caller is told a cap fired without being told which resource it
  // was counted against.
  if (reason === "admission-denied" || reason === "admission-expired") {
    return "capacity";
  }
  if (reason.startsWith("rank-deadline")) return "timeout";
  return "provider-error";
}

/**
 * The authorization step, injectable so a test can exercise the ordering
 * rules without a database. Production always passes the real admission,
 * which is the only thing allowed to authorize a dispatch.
 */
export interface RerankDependencies {
  evaluator?: JevEvaluator;
  configured?: () => boolean;
  admit?: typeof admitJevRequest;
  recordDispatch?: typeof recordJevDispatch;
  /**
   * Where a fallback is reported. Injected like every other dependency here
   * rather than reached for globally: this function's whole shape is
   * injection, and a test that holds the sink can assert on the exact payload
   * at the boundary instead of spying on a global side effect.
   */
  rankingLog?: RankingLogSink;
  scheduler?: ReturnType<typeof getJevScheduler>;
  now?: () => number;
}

/** The narrow slice of an evlog logger this uses. */
export interface RankingLogSink {
  set(fields: Record<string, unknown>): void;
  emit(): void;
}

export interface RerankInput extends RerankDependencies {
  workspaceId: string;
  actor: FileActor;
  epoch: string;
  query: string;
  candidates: FileCandidate[];
  workClass?: JevWorkClass;
  /** Seed passages, for related-document ranking. Empty means search. */
  seedPassages?: string[];
}

interface PairScore {
  resourceId: string;
  score: number;
}

/**
 * What the waves actually observed, collected per candidate.
 *
 * Every field here is an array for one reason: the unit of work is a wave of
 * up to six concurrent pairs, and a scalar per ranking cannot describe six
 * candidates without picking one and implying it spoke for the rest. That is
 * the defect this type exists to make unrepresentable.
 */
interface RankingMeasurement {
  /**
   * Milliseconds from the database minting the grant to this process's
   * dispatch check, one sample per grant that reached the check.
   *
   * This is the quantity `ADMISSION_VALID_MS` has to cover. Emitted on
   * successful rankings too, because the failures are by definition the tail
   * and a window sized on the tail alone is sized on nothing.
   */
  transitMs: number[];
  /** Milliseconds past `expiresAt`, for the grants that arrived expired. */
  expiredByMs: number[];
  /** Every distinct failure reason in the waves, not only the one returned. */
  reasons: Set<string>;
}

/**
 * The measured fields, each present only when it was measured.
 *
 * Absent rather than null throughout, so nothing can be read as "measured,
 * and zero".
 *
 * `expiredByMs` is attributable by construction: it is non-empty only when
 * the dispatch check rejected a grant, which puts `admission-expired` in
 * `reasons`; and `reasons` is emitted whenever the set holds more than one
 * member, so either the singular `reason` *is* `admission-expired` or the
 * `reasons` array names it alongside whatever came first past the post. A
 * reader can always tell which cause the number belongs to.
 */
function measuredFields(
  measured: RankingMeasurement | undefined,
): Record<string, unknown> {
  if (!measured) return {};
  // Sorted so two events with the same causes are the same line, whatever
  // order the wave happened to settle in.
  const reasons = [...measured.reasons].sort();
  return {
    ...(measured.transitMs.length === 0
      ? {}
      : { grantTransitMs: measured.transitMs }),
    ...(reasons.length > 1 ? { reasons } : {}),
    ...(measured.expiredByMs.length === 0
      ? {}
      : { expiredByMs: Math.max(...measured.expiredByMs) }),
  };
}

/**
 * Run the bounded pair evaluations and reorder, or return the input order
 * unchanged with a reason. Never throws: a ranking stage that can fail a
 * search is worse than a search that is merely ordered lexically.
 */
export async function rerankFileCandidates(
  input: RerankInput,
): Promise<RankingOutcome> {
  const clock = input.now ?? (() => Date.now());
  const rankingStartedAt = clock();

  /**
   * Reasons that are configuration or triviality rather than a failure.
   *
   * A disabled model and a single-document corpus would otherwise put a line
   * on every search in an environment with the flag off. `exact-match-head`
   * is deliberately **not** quiet: it reads like the same non-event and is
   * actually ranking being switched off by a filename.
   */
  const QUIET_REASONS = new Set(["model-disabled", "single-candidate"]);

  const emit = (fields: Record<string, unknown>) => {
    const log =
      input.rankingLog ??
      createCoreLogger({ operation: "files_semantic_ranking" });
    log.set({
      candidates: input.candidates.length,
      elapsedMs: clock() - rankingStartedAt,
      ...fields,
    });
    log.emit();
  };

  const unchanged = (
    reason: string | null,
    /**
     * Passed in rather than closed over: an early return has no measurement
     * to hand over, so no measured field can appear on its event.
     */
    measured?: RankingMeasurement,
  ): RankingOutcome => {
    /**
     * Say why the model stage did not apply: a silent fallback looks exactly
     * like a healthy deterministic search.
     *
     * Every field is either one of our own constants or a duration we
     * measured, never provider text and never derived from a document: no
     * query, no filename, no resource id, no snippet. The test asserts the
     * whole key set, so a new field has to be looked at before it is logged.
     *
     * `createCoreLogger` rather than `useLogger`: this function has no Hono
     * context by design.
     */
    if (reason !== null && !QUIET_REASONS.has(reason)) {
      emit({ outcome: "fallback", reason, ...measuredFields(measured) });
    }

    return {
      candidates: input.candidates,
      mode: "deterministic",
      fallbackReason: reason,
      evaluated: 0,
    };
  };

  const configured = input.configured ?? isJevConfigured;
  if (!configured()) return unchanged("model-disabled");
  // One document. Genuinely nothing to order, and not worth a line.
  if (input.candidates.length < 2) return unchanged("single-candidate");

  const isRelated = (input.seedPassages?.length ?? 0) > 0;
  const headSize = isRelated
    ? RELATED_RERANK_CANDIDATES
    : SEARCH_RERANK_CANDIDATES;

  // Protected exact matches keep their positions and are not paid for.
  const protectedHead = input.candidates.filter(
    (candidate) => candidate.exactNameMatch,
  );
  const rankable = input.candidates.filter(
    (candidate) => !candidate.exactNameMatch,
  );
  const head = rankable.slice(0, headSize);
  const tail = rankable.slice(headSize);

  /**
   * Fewer than two candidates *survived the exact-match filter*, which is a
   * different thing from having fewer than two documents.
   *
   * Exact filename matches are pulled out above and never reach the model, so
   * a query that happens to equal a filename removes that document from the
   * rankable set. In a small corpus that silently disables ranking, and it
   * looks exactly like a model problem while being a filename coincidence.
   * It shares no reason string with the trivial case for that reason.
   */
  if (head.length < 2) return unchanged("exact-match-head");

  const scheduler = input.scheduler ?? getJevScheduler();
  const evaluator = input.evaluator ?? gatewayJevEvaluator;
  const admit = input.admit ?? admitJevRequest;
  const recordDispatch = input.recordDispatch ?? recordJevDispatch;
  const model = FILES_RANKING_MODEL;
  const workClass = input.workClass ?? "interactive";
  const deadline = clock() + RANK_DEADLINE_MS;

  const scores: PairScore[] = [];
  const measured: RankingMeasurement = {
    transitMs: [],
    expiredByMs: [],
    reasons: new Set(),
  };
  let failure: string | null = null;

  // Waves of at most six concurrent pairs per query. The deadline covers all
  // of them together, not each one.
  for (
    let offset = 0;
    offset < head.length;
    offset += PER_QUERY_MAX_CONCURRENT
  ) {
    if (failure) break;
    if (clock() >= deadline) {
      // Each `rank-deadline:*` suffix names exactly one return site.
      failure = "rank-deadline:pre-wave";
      break;
    }

    const wave = head.slice(offset, offset + PER_QUERY_MAX_CONCURRENT);
    const results = await Promise.all(
      wave.map(async (candidate): Promise<PairScore | { failed: string }> => {
        const request = isRelated
          ? buildJevRelatedPairRequest({
              seedPassages: input.seedPassages ?? [],
              candidateId: candidate.resourceId,
              candidateTitle: candidate.displayName,
              candidateExcerpt:
                candidate.bestChunkText ?? candidate.displayName,
            })
          : buildJevSearchPairRequest({
              query: input.query,
              candidateId: candidate.resourceId,
              candidateTitle: candidate.displayName,
              candidateExcerpt:
                candidate.bestChunkText ?? candidate.displayName,
            });

        if (isJevRequestRejection(request)) {
          return { failed: `request-rejected:${request.reason}` };
        }

        const decision = scheduler.tryAdmit({
          workspaceId: input.workspaceId,
          workClass,
          inputTokens: request.tokens,
        });
        if (!decision.admitted) return { failed: `quota:${decision.reason}` };

        let settled = false;
        // Hoisted so both paths below can ask the one question that
        // matters: did *we* stop this call, or did the provider fail?
        let deadlineSignal: AbortSignal | null = null;
        try {
          const admission = await admit({
            workspaceId: input.workspaceId,
            actor: input.actor,
            purpose: isRelated ? "related-rank" : "search-rank",
            payloadDigest: request.digest,
            inputTokens: request.tokens,
            model,
            preparedEpoch: input.epoch,
          });

          // Both of these refuse before anything is dispatched, so the slot
          // comes back but the breaker hears nothing: it watches the
          // provider, and our own authorization decisions are not its
          // business.
          if (!admission) {
            scheduler.release();
            return { failed: "admission-denied" };
          }
          /**
           * One clock reading, used for the decision and for both numbers.
           *
           * `checkedAt` is this process's clock; `admittedAt` and `expiresAt`
           * are the database's. Crossing clock domains is deliberate: the
           * dispatch check makes the same comparison, so the window has to
           * cover transit plus skew.
           */
          const checkedAt = Date.now();
          // Every grant that reached the check, not only the ones that
          // failed it: the warm path is the distribution the window has to
          // be sized against.
          measured.transitMs.push(checkedAt - admission.admittedAt.getTime());

          if (!isAdmissionDispatchable(admission, new Date(checkedAt))) {
            scheduler.release();
            await recordDispatch({
              admissionId: admission.id,
              outcome: "expired-before-dispatch",
            });
            measured.expiredByMs.push(
              checkedAt - admission.expiresAt.getTime(),
            );
            return { failed: "admission-expired" };
          }

          /**
           * Bound the call by what is left of the rank deadline: a result that
           * arrives after it is thrown away.
           */
          const remaining = Math.max(0, deadline - clock());
          deadlineSignal = AbortSignal.timeout(remaining);
          const outcome = await evaluator.evaluate({
            request,
            // Related pairs carry seed passages and no query, so they are
            // judged by the seed-based rungs.
            rubric: isRelated ? "relatedness" : "relevance",
            signal: deadlineSignal,
          });

          /**
           * A deadline we imposed is our own refusal, not a provider
           * failure, so it must not count against the breaker. The provider's
           * own timeout is composed separately inside the client.
           */
          if (deadlineSignal.aborted) {
            scheduler.release();
            settled = true;
            await recordDispatch({
              admissionId: admission.id,
              outcome: "rank-deadline",
            });
            return { failed: "rank-deadline:aborted" };
          }

          // Settled before the record is written, and marked so the catch
          // below cannot settle it a second time: a double settle
          // decrements `inFlight` twice (over-admitting later) and adds a
          // breaker sample for one call.
          scheduler.settle(outcome.ok ? "ok" : "failed");
          settled = true;
          await recordDispatch({
            admissionId: admission.id,
            outcome: outcome.ok ? "scored" : (outcome.reason ?? "failed"),
            // The daily spend budget sums this column, so a dispatched call
            // that does not record its cost is a call the budget cannot see.
            costUsd: outcome.costUsd,
          });

          if (!outcome.ok || outcome.score === null) {
            return { failed: `evaluation:${outcome.reason ?? "invalid"}` };
          }

          return { resourceId: candidate.resourceId, score: outcome.score };
        } catch {
          if (!settled) {
            // Same distinction on the throwing path: an abort raised by our
            // own deadline is not evidence about the provider.
            if (deadlineSignal?.aborted) scheduler.release();
            else scheduler.settle("failed");
          }
          return {
            failed: deadlineSignal?.aborted
              ? "rank-deadline:threw"
              : "evaluation:threw",
          };
        }
      }),
    );

    for (const result of results) {
      if ("failed" in result) {
        // First past the post still decides what the caller is told, because
        // `fallbackReason` has to name one return site. The set is what gets
        // reported, because a wave of six can fail six different ways and
        // reporting one of them hides the other five.
        failure ??= result.failed;
        measured.reasons.add(result.failed);
        continue;
      }
      scores.push(result);
    }
  }

  if (failure) return unchanged(failure, measured);
  if (scores.length !== head.length) {
    return unchanged("incomplete-batch", measured);
  }

  const scoreById = new Map(
    scores.map((entry) => [entry.resourceId, entry.score]),
  );
  const reordered = [...head].sort((left, right) => {
    const byScore =
      (scoreById.get(right.resourceId) ?? 0) -
      (scoreById.get(left.resourceId) ?? 0);
    if (byScore !== 0) return byScore;
    // Ties fall back to the fused order, then to a stable id.
    if (left.fusedScore !== right.fusedScore) {
      return right.fusedScore - left.fusedScore;
    }
    return left.resourceId.localeCompare(right.resourceId);
  });

  emit({ outcome: "applied", ...measuredFields(measured) });

  return {
    candidates: [...protectedHead, ...reordered, ...tail],
    mode: "model",
    fallbackReason: null,
    evaluated: scores.length,
  };
}
