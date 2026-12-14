import type { AdEvalJudgeVerdict } from "./ad-eval-judge";

export interface StudioQaScore {
  verdict: AdEvalJudgeVerdict;
  model: string;
  costUsd: number | null;
  latencyMs: number;
}

export interface StudioQaState {
  phase: "scoring" | "submitting" | "waiting" | "comparing" | "done";
  startedAt: number;
  first?: StudioQaScore;
  second?: StudioQaScore;
  trigger?: string;
  requestId?: string;
  submittedAt?: number;
  remakeEstimateUsd?: number;
  winner?: 1 | 2;
  outcome?: string;
  latencyMs?: number;
  estimatedCostUsd?: number;
}

export function remakeCritique({ verdict }: StudioQaScore): string | null {
  const criteria = Object.entries(verdict.criteria);
  const failures = criteria.filter(
    ([key, value]) => key !== "brand_fit" && value.score <= 3,
  );
  if (verdict.overall >= 4 && !failures.length) return null;
  const evidence = failures.length
    ? failures
    : criteria.filter(([, value]) => value.score < 5);
  return (
    [
      ...new Set([
        ...evidence.map(([, value]) => value.reason),
        ...verdict.issues,
      ]),
    ]
      .join(" ")
      .slice(0, 900) || "Improve adherence to the original brief."
  );
}

interface Candidate {
  url: string;
  width: number | null;
  height: number | null;
  contentType?: string | null;
}
interface QaDependencies {
  checkpoint(state: StudioQaState): Promise<void>;
  score(url: string): Promise<StudioQaScore>;
  submit(critique: string): Promise<string | null>;
  poll(id: string): Promise<Candidate | "pending" | null>;
  imageEstimateUsd: number;
}

/** One checkpoint before each paid operation. A reclaimed ambiguous operation delivers the original. */
export async function selectStudioImage(
  first: Candidate,
  previous: StudioQaState | undefined,
  deps: QaDependencies,
): Promise<Candidate | null> {
  const state: StudioQaState = {
    ...(previous ?? { phase: "scoring", startedAt: Date.now() }),
  };
  const save = async (phase: StudioQaState["phase"]) => {
    state.phase = phase;
    await deps.checkpoint({ ...state });
  };
  const finish = async (outcome: string, second?: Candidate) => {
    state.winner = second ? 2 : 1;
    state.outcome = outcome;
    state.latencyMs = Date.now() - state.startedAt;
    state.estimatedCostUsd =
      deps.imageEstimateUsd +
      (state.remakeEstimateUsd ?? 0) +
      (state.first?.costUsd ?? 0) +
      (state.second?.costUsd ?? 0);
    await save("done");
    return second ?? first;
  };
  if (previous?.phase === "done" && previous.winner === 1) return first;
  if (!previous) {
    await save("scoring");
    const score = await deps.score(first.url).catch(() => null);
    if (!score) return finish("judge unavailable");
    state.first = score;
    const critique = remakeCritique(score);
    if (!critique) return finish("accepted");
    state.trigger = critique;
    await save("submitting");
    const id = await deps.submit(critique).catch(() => null);
    if (!id) return finish("remake submission unavailable");
    state.requestId = id;
    state.submittedAt = Date.now();
    state.remakeEstimateUsd = deps.imageEstimateUsd;
    await save("waiting");
    return null;
  }
  if (!state.requestId || (state.phase !== "waiting" && state.phase !== "done"))
    return finish("interrupted operation");
  const second = await deps
    .poll(state.requestId)
    .catch(() => "pending" as const);
  if (second === "pending") {
    return Date.now() - (state.submittedAt ?? state.startedAt) < 300_000
      ? null
      : finish("remake timed out");
  }
  if (!second) return finish("remake unavailable");
  if (state.phase === "done") return second;
  await save("comparing");
  const score = await deps.score(second.url).catch(() => null);
  if (!score) return finish("second judge unavailable");
  state.second = score;
  return state.first && score.verdict.overall > state.first.verdict.overall
    ? finish("remake won", second)
    : finish("original retained");
}
