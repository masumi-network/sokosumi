import {
  type StudioImageIntent,
  studioBriefExcludesText,
} from "@sokosumi/utils";
import type { StudioPixelFinding } from "./ad-eval-checks";
import type { AdEvalJudgeVerdict } from "./ad-eval-judge";

const continuousScene =
  "Continue the same sky, light and ground naturally to every edge.";
const repairs: Record<StudioPixelFinding["id"], string> = {
  aspect: "Use the requested canvas shape.",
  headline_clearance:
    "Keep the whole headline inside the intended central area of the scene.",
  headline_lines: "Fit each requested line on its own uninterrupted baseline.",
  headline_height:
    "Use a larger display face with clear space around the lettering.",
  scene_continuity: continuousScene,
  unwanted_text:
    "Leave all surfaces unlettered. Convey the idea through composition, light and materials.",
};

export function resolveStudioIntent(
  brief: string,
  story: boolean,
  supplied: StudioImageIntent = {},
): StudioImageIntent {
  const intent = { ...supplied };
  if (studioBriefExcludesText(brief)) intent.noText = true;
  if (
    intent.subjectCount === undefined &&
    /\b(?:one|a single) (?:broken|cracked|chipped|fractured)\s+\w+/iu.test(
      brief,
    )
  )
    intent.subjectCount = 1;
  if (story && !intent.safeArea) {
    const clearance =
      /(?:top and bottom|upper and lower)\s+(\d{1,2})\s*%/iu.exec(brief)?.[1];
    const inset =
      clearance !== undefined && Number(clearance) < 50
        ? Number(clearance) / 100
        : 0.2;
    intent.safeArea = { left: 0, right: 1, top: inset, bottom: 1 - inset };
  }
  return intent;
}

export function scenePrompt(text: string, intent: StudioImageIntent) {
  // Protect exact copy even when the headline itself uses layout vocabulary.
  const literals = (intent.requiredLines ?? [])
    .filter(Boolean)
    .toSorted((a, b) => b.length - a.length)
    .map((line) => line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(
    [
      ...literals,
      '"(?:\\\\.|[^"\\\\])*"',
      "“[^”]*”",
      "‘[^’]*’",
      "(?<![\\p{L}\\p{N}])'[^'\n]+'(?![\\p{L}\\p{N}])",
    ].join("|"),
    "gu",
  );
  let start = 0;
  let result = "";
  const translate = (part: string) =>
    part
      .replace(
        /\bno vignette or (?:border|margin)s?\b/gi,
        "consistent photographic exposure to every edge",
      )
      .replace(/\b(open |natural )?(sky|ground|trail) band\b/gi, "$1$2")
      .replace(
        /\b(?:strip|band|panel) of (?:open |shaded |uncluttered )?(sky|trail|ground|wall|water|scenery|negative space)\b/gi,
        "naturally open area of $1",
      )
      .replace(
        /\bno (?:added )?panels?,? (?:borders?(?: or vignettes?)?|letterboxing)\b/gi,
        "one continuous photographic scene",
      )
      .replace(
        /\b(?:no|without|avoid|remove|eliminate) (?:any |a |the )?(?:visible |dark |blurred? )?(?:horizontal (?:strip|band)s?|borders?|(?:safe )?margins?)\b/gi,
        "continuous scenery",
      )
      .replace(
        /\b(?:horizontal\s+(?:strip|band)s?|borders?)\b/gi,
        "uninterrupted scene",
      )
      .replace(/\b(?:safe\s+)?margins?\b/gi, "clear space");
  for (const match of text.matchAll(pattern)) {
    result += translate(text.slice(start, match.index)) + match[0];
    start = match.index + match[0].length;
  }
  return result + translate(text.slice(start));
}

/** The judge describes defects. Send a repair direction for layout failures. */
export function remakeDirection(critique: string, intent: StudioImageIntent) {
  const directions = new Set<string>();
  for (const sentence of critique.split(/(?<=[.!?])\s+/u)) {
    if (
      /\b(?:margins?|strips?|bands?|borders?|caption (?:box|bar|panel))\b/i.test(
        sentence,
      )
    ) {
      directions.add(continuousScene);
      directions.add(repairs.headline_clearance);
    } else {
      directions.add(scenePrompt(sentence, intent));
    }
  }
  return [...directions].join(" ");
}

export function studioSceneDirection(
  intent: StudioImageIntent,
  story: boolean,
  brief = "",
  portrait = story,
) {
  const description: string[] = [];
  if (story) description.push(continuousScene);
  if (story && intent.requiredLines?.length)
    description.push(
      "Place the focal subject and the complete headline at distinct heights. Choose a naturally continuous light or dark field behind the full line, with the opposite ink tone. Keep the subject silhouette and horizon clear of the letters.",
    );
  const area = intent.safeArea;
  if (area && intent.requiredLines?.length)
    description.push(
      `Place the complete headline between ${Math.round(area.left * 100)}% and ${Math.round(area.right * 100)}% across and ${Math.round(area.top * 100)}% and ${Math.round(area.bottom * 100)}% down the scene.`,
    );
  if (intent.subjectCount)
    description.push(
      `Show exactly ${intent.subjectCount} primary ${intent.subjectCount === 1 ? "subject" : "subjects"}.`,
    );
  if (
    intent.subjectCount === 1 &&
    /\b(?:cracked|broken|fractured|fissure)\b/i.test(brief)
  )
    description.push(
      "Keep one connected silhouette with a partial fissure that terminates within the material.",
    );
  if (intent.requiredLines?.length)
    description.push(
      "Exact headline copy: " +
        intent.requiredLines.map((line) => JSON.stringify(line)).join(" / "),
    );
  if (intent.lineLock) description.push(repairs.headline_lines);
  if (portrait && intent.requiredLines?.length === 2)
    description.push(
      "Compose exactly two horizontal rows across the full width of the scene above or below the product. Reserve this space first, using the continuous background. Put the entire product silhouette at a separate height. Fit each complete phrase on one row, reducing type size as needed. Reflow any inherited side-column lettering into these two rows.",
    );
  else if (
    intent.lineLock === "multiple" &&
    (intent.requiredLines?.length ?? 0) > 1
  )
    description.push(
      "Give the longest requested line enough horizontal span to stay intact. Place the whole text block above or below the subject when a side column would wrap the words.",
    );
  return description.join(" ");
}

export interface StudioQaScore {
  verdict: AdEvalJudgeVerdict;
  findings?: StudioPixelFinding[];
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

export function remakeCritique({
  verdict,
  findings = [],
}: StudioQaScore): string | null {
  const criteria = Object.entries(verdict.criteria);
  const failures = criteria.filter(([, value]) => value.score <= 3);
  const defects = findings.filter((f) => f.pass === false);
  if (verdict.overall >= 4.5 && !failures.length && !defects.length)
    return null;
  const evidence = failures.length
    ? failures
    : criteria.filter(([, value]) => value.score < 5);
  return (
    [
      ...new Set([
        ...defects.map((f) => repairs[f.id]),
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
  const firstScore = state.first;
  // An unreadable crop cannot prove a mandatory defect was repaired.
  const comparable = new Set(
    [...(firstScore?.findings ?? []), ...(score.findings ?? [])]
      .filter((finding) => finding.pass !== null)
      .map((finding) => finding.id),
  );
  const missingOrFailed = (candidate?: StudioQaScore) =>
    [...comparable].filter(
      (id) =>
        candidate?.findings?.find((check) => check.id === id)?.pass !== true,
    ).length;
  const originalDefects = missingOrFailed(firstScore);
  const remakeDefects = missingOrFailed(score);
  const passes = (candidate: StudioQaScore) =>
    candidate.verdict.overall >= 4.5 &&
    Object.values(candidate.verdict.criteria).every(
      (criterion) => criterion.score > 3,
    );
  const preferScore =
    firstScore &&
    (passes(firstScore) !== passes(score)
      ? passes(score)
      : score.verdict.overall > firstScore.verdict.overall);
  return firstScore &&
    (remakeDefects < originalDefects ||
      (remakeDefects === originalDefects && preferScore))
    ? finish("remake won", second)
    : finish("original retained");
}
