import { generateText, Output } from "ai";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import {
  type CreativeBudgetLedger,
  type CreativeHarnessCharge,
  estimateStepHoldUsd,
} from "@/services/cmo-creative-harness.service";
import {
  addLaunchSpend,
  LAUNCH_CLOSING_SECONDS,
  LAUNCH_WORDS_PER_SECOND,
  type LaunchScript,
  type LaunchSpend,
  type LaunchWord,
  launchScriptProblems,
  launchScriptSchema,
  launchScriptText,
  launchVoiceProblems,
  launchVoiceWindow,
} from "./launch-film";

export const LAUNCH_SCRIPT_TRIES = 3;
const SCRIPT_MAX_OUTPUT_TOKENS = 6000;
const SCRIPT_TIMEOUT_MS = 60_000;

export const LAUNCH_SCRIPT_INSTRUCTIONS = `You write the spoken script of a launch film. It sells one idea, not a feature list. One argument in six sections, each setting up the next. The brief gives the film length; the shares below are of that length.
- hook (first 7%): one short line about the world, not the product, that makes a stranger curious. Past tense or a plain observation. No question, no brand.
- buildUp (to 30%): what people built or did before, in escalating beats of two to five words. Rhythm matters more than information.
- pivot (to 40%): the turn. One line that says something changed, and stops just short of saying what.
- problem (to 57%): what is still wrong today, in the buyer's own terms, as one concrete picture. It is the problem this product exists for.
- convergence (to 83%): the idea that resolves it, as a "what if" or a plain claim, built in two or three beats. Still no brand name and no feature names.
- reveal (the rest): one line that names the new state of the world. The film then closes on the brand and its bare domain, shown, not spoken.
The brand and product name appear nowhere before the reveal. Every claim comes from the brief. Write for the ear: short words, no lists of features, no "seamless", "effortless", "revolutionary" or other filler. The voice must fill the film and stop ${LAUNCH_CLOSING_SECONDS} seconds before its end, so the word count matters: the brief gives it. The script is spoken at once; when it runs long or short you are told the real times and write it again.`;

/** What the model is paid for one call, added to a film's spend. */
export function addLaunchCharge(
  spend: LaunchSpend,
  charge: CreativeHarnessCharge,
): void {
  addLaunchSpend(spend, {
    usd: charge.settledUsd,
    inputTokens: charge.inputTokens ?? 0,
    cachedInputTokens: charge.cachedInputTokens ?? 0,
    outputTokens: charge.outputTokens ?? 0,
    steps: 1,
  });
}

export interface LaunchScriptDraft {
  script: LaunchScript;
  providerMetadata: unknown;
  usage:
    | {
        inputTokens?: number;
        outputTokens?: number;
        inputTokenDetails?: { cacheReadTokens?: number };
      }
    | undefined;
}

async function draftWithModel(
  model: string,
  prompt: string,
  signal: AbortSignal | undefined,
): Promise<LaunchScriptDraft> {
  const request = sokoBotModelRequest({ role: "agent", model, purpose: "cmo" });
  const timeout = AbortSignal.timeout(SCRIPT_TIMEOUT_MS);
  const { output, usage, providerMetadata } = await generateText({
    telemetry: { functionId: "launch-film-script" },
    ...request,
    system: LAUNCH_SCRIPT_INSTRUCTIONS,
    prompt,
    output: Output.object({ schema: launchScriptSchema }),
    maxOutputTokens: SCRIPT_MAX_OUTPUT_TOKENS,
    abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  return { script: output, providerMetadata, usage };
}

export interface LaunchScriptResult {
  script: LaunchScript;
  voice: Uint8Array;
  words: LaunchWord[];
}

/**
 * Writes the script and speaks it until it fits the film, at most
 * `LAUNCH_SCRIPT_TRIES` times. Returns why no script was kept instead of
 * throwing for a script that never fit: the caller then makes an ordinary
 * commercial.
 */
export async function writeLaunchScript(input: {
  brief: string;
  brandName: string;
  seconds: number;
  languageCode: string;
  model: string;
  ledger: CreativeBudgetLedger;
  spend: LaunchSpend;
  speak: (text: string) => Promise<{ bytes: Uint8Array; words: LaunchWord[] }>;
  draft?: (prompt: string) => Promise<LaunchScriptDraft>;
  signal?: AbortSignal;
}): Promise<LaunchScriptResult | { failed: string }> {
  const window = launchVoiceWindow(input.seconds);
  const target = Math.round(
    ((window.earliest + window.latest) / 2) * LAUNCH_WORDS_PER_SECOND,
  );
  const task = [
    input.brief,
    `Write the script in the language with the code "${input.languageCode}".`,
    `The voice speaks about ${LAUNCH_WORDS_PER_SECOND} words a second and must end between ${window.earliest.toFixed(1)}s and ${window.latest.toFixed(1)}s: write about ${target} words in total.`,
  ].join("\n\n");
  let problems: string[] = [];
  let last: LaunchScript | null = null;
  for (let attempt = 1; attempt <= LAUNCH_SCRIPT_TRIES; attempt += 1) {
    input.signal?.throwIfAborted();
    const prompt: string =
      last && problems.length
        ? `${task}\n\nYour last script:\n${JSON.stringify(last)}\n\nIt was not accepted:\n- ${problems.join("\n- ")}`
        : task;
    const hold = input.ledger.reserve(
      attempt,
      input.model,
      estimateStepHoldUsd(
        Buffer.byteLength(LAUNCH_SCRIPT_INSTRUCTIONS + prompt, "utf8"),
        0,
        SCRIPT_MAX_OUTPUT_TOKENS,
        input.model,
      ),
    );
    const startedAt = performance.now();
    const draft: LaunchScriptDraft = await (input.draft
      ? input.draft(prompt)
      : draftWithModel(input.model, prompt, input.signal));
    addLaunchCharge(
      input.spend,
      input.ledger.settle(
        hold,
        draft.providerMetadata,
        draft.usage,
        Math.round(performance.now() - startedAt),
      ),
    );
    const script: LaunchScript = draft.script;
    last = script;
    problems = launchScriptProblems(script, input.brandName);
    if (problems.length) continue;
    const voice = await input.speak(launchScriptText(script));
    problems = launchVoiceProblems(script, voice.words, input.seconds);
    if (!problems.length)
      return { script, voice: voice.bytes, words: voice.words };
  }
  return { failed: problems[0] ?? "No script was written." };
}
