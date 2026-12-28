import { type LanguageModel, ToolLoopAgent, tool, type UserContent } from "ai";
import type { Browser } from "puppeteer-core";
import { z } from "zod";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import {
  type BudgetHold,
  CreativeBudgetLedger,
  CreativeHarnessBudgetError,
  estimateStepHoldUsd,
} from "@/services/cmo-creative-harness.service";
import {
  addLaunchSpend,
  LAUNCH_FPS,
  LAUNCH_GIVE_UP_MS,
  LAUNCH_HEIGHT,
  LAUNCH_MAX_FOOTAGE_SECONDS,
  LAUNCH_MAX_LAST_SCENE_SECONDS,
  LAUNCH_MAX_SCENE_SECONDS,
  LAUNCH_NEVER_REACHED,
  LAUNCH_SHEET_NAME,
  LAUNCH_WIDTH,
  type LaunchPlan,
  type LaunchScene,
  type LaunchState,
  type LaunchStore,
  launchPartsNeeded,
  launchSceneProblems,
  launchSceneSchema,
  launchSectionSpans,
  launchSectionTimes,
  readLaunchState,
  saveLaunchState,
} from "./launch-film";
import { launchBeatBlock, snapLaunchScenes } from "./launch-film-music";
import {
  type LaunchAssets,
  type LaunchTakes,
  launchPreviewSheet,
  renderLaunchPart,
} from "./launch-film-render";
import { addLaunchCharge } from "./launch-film-script";

/** Model calls one film may make, script drafts included, across every invocation. */
export const LAUNCH_MAX_STEPS = 14;
/** After this long the director stops revising and renders what it has. */
export const LAUNCH_DIRECT_WINDOW_MS = 9 * 60_000;
/** Time one model step may need: the director never starts one with less left. */
export const LAUNCH_WRITE_STEP_RESERVE_MS = 150_000;
export const LAUNCH_REVISE_STEP_RESERVE_MS = 90_000;
/** Time a preview sheet may need. */
export const LAUNCH_PREVIEW_RESERVE_MS = 45_000;
/** Frames a second assumed until a part of this film was timed. */
const ASSUMED_RENDER_FPS = 5;
/** Loading a scene and encoding and storing its part, on top of its frames. */
const PART_OVERHEAD_MS = 10_000;
/** How long one hold of the browser renders parts before giving it back. */
export const LAUNCH_RENDER_SLICE_MS = 20_000;
const WRITE_MAX_OUTPUT_TOKENS = 32_000;
const REVISE_MAX_OUTPUT_TOKENS = 20_000;

/** How cuts are paced: to the music's beat, or (video music off) to the spoken phrases as before. */
const PACE = {
  beat: {
    fast: "Fast, and on the beat. The music has a fixed beat (given with the script): a new picture every 2 or 3 beats (1 to 1.5 seconds), a single beat in a fast run, cut on the beat nearest the spoken phrase.",
    follows:
      "It follows the voice and the beat. What is on screen at a moment is the word the voice says at that moment, and every cut lands on a beat of the music.",
  },
  voice: {
    fast: "Fast. A new picture every 0.8 to 1.6 seconds, on the beat of a spoken phrase.",
    follows:
      "It follows the voice. What is on screen at a moment is the word the voice says at that moment, and every cut lands on a spoken beat or a breath.",
  },
};

/** The director's instructions; `onBeat` cuts the film to the music's beat. */
export function launchDirectorInstructions(onBeat: boolean): string {
  const pace = PACE[onBeat ? "beat" : "voice"];
  return `You are the director and motion designer of a 16:9 launch film (${LAUNCH_WIDTH}x${LAUNCH_HEIGHT}, ${LAUNCH_FPS} fps). It sells one idea, not a feature list. The script is written and spoken already; you get it with the time of every word. You write the film as scenes and you look at your own frames before you finish. The film has no captions or subtitles: the type you put on screen is the picture.

THE FILM (write_scenes). Cut it to the spoken times.
- ${pace.fast} No scene over ${LAUNCH_MAX_SCENE_SECONDS} seconds except the last (up to ${LAUNCH_MAX_LAST_SCENE_SECONDS}).
- Type is the picture. The word that matters fills the frame: one word, 300px or larger, every letter inside the frame. Alternate black on white, white on black, and the brand's accent on black. Most scenes carry one word or none.
- Mostly black and white. The brand's colours arrive as punctuation: one full-colour scene at the pivot, and again from the convergence on.
- Pictures between the words: the generated shots in cuts of 0.8 to 1.5 seconds (grade "bw" before the pivot), and pictures you draw in code: particles gathering into shapes, lines converging, grain, smears, grids, a single object. Nothing is a slide: no bullet lists, no cards, no numbered steps, no browser frames, no progress bars.
- The product page is not the picture. It may appear once, after the convergence, for under two seconds, and only if it helps. Never draw product UI that is not in the capture.
- The brand is not named or shown before the last scene. Cut the reveal like everything before it: its words big, a new picture for each phrase, never one small line held across several scenes. The last scene is the closing card on black: the whole reveal line, centred, as the voice finishes it; then, for the last 2 to 2.5 seconds of the film and no longer, the logo and the bare domain in its place.

Two kinds of scene:
- html: a full HTML document you write. It is rendered frame by frame. Animate with CSS @keyframes or the Web Animations API only: every animation is paused and seeked to the frame's time, so animations must run from the scene's start (use animation-delay for later moments, animation-fill-mode: both) and never depend on timers, requestAnimationFrame or scroll events. You may also define window.__seek = (seconds) => {...} to place things yourself, for example to draw a <canvas> for that exact time; anything random must come from a fixed seed so the same time always draws the same frame.
- footage: one of the generated live-action shots (5 seconds each, silent), from takeStartSec. You may give it html as a transparent overlay (same rules, body background transparent) for type over the picture.

Assets, by relative address inside your HTML: only the ones listed in the brief (for example ./page.jpg, ./logo.png). Nothing else loads: no web fonts, no remote images, no scripts from the network. The fonts are Inter and Montserrat. The page capture is the real product page: if you show it, show it honestly, full bleed, cropped with background-position or a clipped <img>. Never state a fact that is not in the brief.

What must be true of the finished film, however you design it:
- ${pace.follows}
- Something moves in every scene: a word slams, scales or wipes in within its first 0.15 seconds, a drawn picture evolves, a shot plays. A word on a flat ground is right; an empty flat frame is not.
- Use at most ${LAUNCH_MAX_FOOTAGE_SECONDS} seconds of footage in total.
- The accent, the logo file and the fonts named in the brief are this brand's. One type family for the whole film, heavy weight for the big words.
- The scenes add up to exactly the film length.

How you work: write_scenes sets the whole film. You are then shown your film as it renders, one or two moments per scene. Fix everything that looks wrong in one revise_scenes call (clipped or small type, two scenes in a row that look the same, a scene that reads as a slide, static scenes), look again, and call finish when the frames hold up. Every step costs money and time: do not revise what already works.`;
}

const scenesInput = z.object({
  scenes: z.array(launchSceneSchema).min(6).max(40),
});
const revisionsInput = z.object({
  scenes: z.array(launchSceneSchema).min(1).max(40),
});
const finishInput = z.object({ rationale: z.string().max(600) });

export interface LaunchDirectorInput {
  seconds: number;
  plan: LaunchPlan;
  store: LaunchStore;
  /** What scene HTML may load, by file name (`page.jpg`, `logo.png`). */
  assets: LaunchAssets;
  /** The product page in strips, shown once with the first write. */
  pageStrips: { label: string; png: Uint8Array }[];
  /** The shots filmed so far. */
  takes: () => Promise<LaunchTakes>;
  /** Contact sheets of the shots filmed so far, shown once with the first write. */
  takeSheets: () => Promise<{ label: string; jpeg: Uint8Array }[]>;
  /** Runs `work` with a browser; throws when none is free before `signal` ends. */
  withBrowser: <T>(
    work: (browser: Browser) => Promise<T>,
    signal: AbortSignal,
  ) => Promise<T>;
  /** When this invocation must have stopped. */
  deadlineMs: number;
  maxUsd: number;
  model: string;
  /** Cut to the music's beat (CMO_VIDEO_MUSIC on); off cuts to the voice alone. */
  onBeat: boolean;
  /** In place of the gateway model, for tests. */
  languageModel?: LanguageModel;
  now?: () => number;
}

function spokenBlock(
  plan: LaunchPlan,
  seconds: number,
  onBeat: boolean,
): string {
  const end = plan.words.at(-1)!.end;
  return [
    "The script as spoken (cut the film to these times):",
    ...launchSectionTimes(plan.script, plan.words),
    `Word by word: ${plan.words.map((word) => `${word.word}@${word.start.toFixed(2)}`).join(" ")}`,
    `The voice ends at ${end.toFixed(1)}s; music carries the closing card.`,
    ...(onBeat
      ? [launchBeatBlock(seconds, launchSectionSpans(plan.script, plan.words))]
      : []),
  ].join("\n");
}

function scenesAreSound(state: LaunchState, seconds: number): boolean {
  return (
    state.scenes.length > 0 &&
    launchSceneProblems(state.scenes, seconds).length === 0
  );
}

function fail(state: LaunchState, failure: string): void {
  state.status = "failed";
  state.failure = failure.slice(0, 500);
}

/**
 * Moves one film forward as far as this invocation's time allows: directs
 * (write, preview, revise) and then renders every part that does not need
 * footage. The checkpoint in `store` is saved after every accepted change and
 * every rendered part, so the next invocation resumes where this one stopped.
 * Throws only what `withBrowser` throws for a browser it could not give.
 */
export async function advanceLaunchFilm(
  input: LaunchDirectorInput,
): Promise<LaunchState | null> {
  const now = input.now ?? Date.now;
  const state = await readLaunchState(input.store);
  if (!state || state.status === "ready" || state.status === "failed")
    return state;
  if (now() - state.startedAt > LAUNCH_GIVE_UP_MS) {
    fail(
      state,
      state.scenes.length
        ? "The film was not ready in time."
        : LAUNCH_NEVER_REACHED,
    );
    await saveLaunchState(input.store, state);
    return state;
  }
  if (state.pendingStepUsd !== undefined) {
    // The run that started this step was stopped before it could record it:
    // count the step at the most it could have cost.
    addLaunchSpend(state.spend, { usd: state.pendingStepUsd, steps: 1 });
    state.pendingStepUsd = undefined;
    await saveLaunchState(input.store, state);
  }
  if (state.status === "directing") await direct(input, state, now);
  if (state.status === "rendering") await renderParts(input, state, now);
  return state;
}

async function direct(
  input: LaunchDirectorInput,
  state: LaunchState,
  now: () => number,
): Promise<void> {
  const { seconds, store } = input;
  const save = () => saveLaunchState(store, state);
  const timeLeft = () => input.deadlineMs - now();
  const ledger = new CreativeBudgetLedger(
    Math.max(0.000001, input.maxUsd - state.spend.usd),
  );
  let steps = state.spend.steps;
  const spoken = spokenBlock(input.plan, seconds, input.onBeat);
  const instructions = launchDirectorInstructions(input.onBeat);
  const spans = launchSectionSpans(input.plan.script, input.plan.words);
  let sheet: Uint8Array | null = state.previewed
    ? await store.get(LAUNCH_SHEET_NAME)
    : null;
  if (state.previewed && !sheet) state.previewed = false;
  let capped: string | null = null;

  /** Draws the scenes as they are now, once they pass the checks. */
  const preview = async (): Promise<void> => {
    const takes = await input.takes();
    let failure: unknown;
    const drawn = await input.withBrowser(
      (browser) =>
        launchPreviewSheet(browser, state.scenes, input.assets, takes).catch(
          (error: unknown) => {
            failure = error;
            return null;
          },
        ),
      AbortSignal.timeout(Math.max(1, timeLeft())),
    );
    if (!drawn) {
      state.problems = [
        `The scenes could not be drawn: ${String(failure).slice(0, 400)}`,
      ];
      return;
    }
    sheet = drawn;
    await store.put(LAUNCH_SHEET_NAME, drawn, "image/jpeg");
    state.previewed = true;
    state.spend.previews += 1;
  };

  const accept = async (written: LaunchScene[], revised: number) => {
    // Cuts go onto the beat before anything is checked or drawn.
    const next = input.onBeat
      ? snapLaunchScenes(written, seconds, spans)
      : written;
    state.scenes = next;
    state.problems = launchSceneProblems(next, seconds);
    state.previewed = false;
    state.spend.revisions += revised;
    sheet = null;
    await save();
    // The director is told which lengths changed, so its timings inside a scene can follow.
    const moved = next.flatMap((scene, index) =>
      scene.durationSec === written[index]!.durationSec
        ? []
        : [`${scene.id} is now ${scene.durationSec}s`],
    );
    return {
      ...(state.problems.length
        ? { ok: false, problems: state.problems }
        : { ok: true, scenes: next.length }),
      ...(moved.length ? { movedOntoTheBeat: moved } : {}),
    };
  };

  const tools = {
    write_scenes: tool({
      description:
        "Set the whole film: every scene in order. Replaces any earlier scenes.",
      inputSchema: scenesInput,
      execute: ({ scenes }) => accept(scenes, 0),
    }),
    revise_scenes: tool({
      description:
        "Replace scenes by id (same shape as in write_scenes), as many as need fixing in one call. Keep the film's total length.",
      inputSchema: revisionsInput,
      execute: async ({ scenes }) => {
        const unknown = scenes.filter(
          (scene) => !state.scenes.some((old) => old.id === scene.id),
        );
        if (unknown.length) {
          state.problems = unknown.map((scene) => `No scene "${scene.id}".`);
          await save();
          return { ok: false, problems: state.problems };
        }
        const byId = new Map(scenes.map((scene) => [scene.id, scene]));
        return await accept(
          state.scenes.map((old) => byId.get(old.id) ?? old),
          byId.size,
        );
      },
    }),
    finish: tool({
      description: "The frames hold up: render the film.",
      inputSchema: finishInput,
      execute: async ({ rationale }) => {
        state.finished = rationale;
        await save();
        return { ok: true };
      },
    }),
  };
  type ToolName = keyof typeof tools;

  /** Whether another model step may start, and why not when it may not. */
  const mayStep = (): boolean => {
    if (state.finished !== null) return false;
    if (steps >= LAUNCH_MAX_STEPS) capped = "step cap";
    else if (now() - state.startedAt > LAUNCH_DIRECT_WINDOW_MS)
      capped = "directing window";
    if (capped) return false;
    const sound = scenesAreSound(state, seconds);
    const reserve =
      (state.scenes.length
        ? LAUNCH_REVISE_STEP_RESERVE_MS
        : LAUNCH_WRITE_STEP_RESERVE_MS) +
      (sound && !state.previewed ? LAUNCH_PREVIEW_RESERVE_MS : 0);
    return timeLeft() >= reserve;
  };

  let hold: BudgetHold | null = null;
  let stepStartedAt = 0;
  const request = sokoBotModelRequest({
    role: "agent",
    model: input.model,
    purpose: "cmo",
  });
  const agent = new ToolLoopAgent({
    model: input.languageModel ?? request.model,
    instructions,
    tools,
    toolChoice: "required",
    maxRetries: 1,
    providerOptions: request.providerOptions,
    stopWhen: [() => !mayStep()],
    prepareStep: async () => {
      if (scenesAreSound(state, seconds) && !state.previewed) {
        await preview();
        await save();
      }
      const content: UserContent = [];
      let activeTools: ToolName[];
      const rejected = state.problems.length
        ? `\n\nNot accepted:\n- ${state.problems.join("\n- ")}`
        : "";
      const step = `Step ${steps + 1} of at most ${LAUNCH_MAX_STEPS}.`;
      if (!state.scenes.length) {
        activeTools = ["write_scenes"];
        const sheets = await input.takeSheets();
        content.push({
          type: "text",
          text: `${input.plan.brief}\n\n${spoken}\n\n${
            sheets.length
              ? "The shots filmed so far follow the page."
              : "The shots are being filmed while you work: direct them from their descriptions. Until a shot exists it shows as a grey frame."
          }${rejected}`,
        });
        for (const strip of input.pageStrips)
          content.push(
            { type: "text", text: strip.label },
            { type: "file", data: strip.png, mediaType: "image/png" },
          );
        for (const shot of sheets)
          content.push(
            { type: "text", text: shot.label },
            { type: "file", data: shot.jpeg, mediaType: "image/jpeg" },
          );
      } else if (!state.previewed || !sheet) {
        activeTools = ["revise_scenes", "write_scenes"];
        content.push({
          type: "text",
          text: `${spoken}\n\n${step} Your scenes are not a film yet. Fix them with one revise_scenes call.${rejected}\n\nYour scenes now:\n${JSON.stringify(state.scenes)}`,
        });
      } else {
        activeTools = ["revise_scenes", "write_scenes", "finish"];
        content.push(
          {
            type: "text",
            text: `${spoken}\n\n${step} Your film as it renders now, in order, one or two moments per scene, each labelled with its time in the film. Look for clipped or small type, two neighbours that look the same, a scene that reads as a slide, an empty frame, a scene that does not move between its two moments, and a word on screen that is not the word spoken at that time. Fix everything that is wrong in one revise_scenes call, or finish.\n\nYour scenes now:\n${JSON.stringify(state.scenes)}`,
          },
          { type: "file", data: sheet, mediaType: "image/jpeg" },
        );
      }
      const maxOutputTokens = state.scenes.length
        ? REVISE_MAX_OUTPUT_TOKENS
        : WRITE_MAX_OUTPUT_TOKENS;
      const text = content
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("");
      hold = ledger.reserve(
        steps + 1,
        input.model,
        estimateStepHoldUsd(
          Buffer.byteLength(instructions + text, "utf8"),
          content.filter((part) => part.type === "file").length,
          maxOutputTokens,
          input.model,
        ),
      );
      state.pendingStepUsd = hold.holdUsd;
      await save();
      stepStartedAt = performance.now();
      return {
        activeTools,
        maxOutputTokens,
        messages: [{ role: "user" as const, content }],
      };
    },
    onStepFinish: async (step) => {
      if (!hold) return;
      addLaunchCharge(
        state.spend,
        ledger.settle(
          hold,
          step.providerMetadata,
          step.usage,
          Math.round(performance.now() - stepStartedAt),
        ),
      );
      hold = null;
      state.pendingStepUsd = undefined;
      steps = state.spend.steps;
      await save();
    },
  });

  if (mayStep()) {
    let thrown: { error: unknown } | null = null;
    try {
      await agent.generate({
        prompt: "Direct the launch film.",
        abortSignal: AbortSignal.timeout(Math.max(1, timeLeft())),
      });
    } catch (error) {
      if (error instanceof CreativeHarnessBudgetError) capped = "spend cap";
      else if (timeLeft() > 0 && !isAbort(error)) thrown = { error };
    }
    if (hold) {
      // A step cut off by the deadline or by an error was still paid for.
      addLaunchCharge(
        state.spend,
        ledger.settle(hold, undefined, undefined, 0),
      );
      hold = null;
    }
    state.pendingStepUsd = undefined;
    if (thrown) {
      await save();
      throw thrown.error;
    }
  }
  // The stop conditions are read once more: the last step may have met one.
  mayStep();
  if (state.finished !== null || capped) {
    if (scenesAreSound(state, seconds)) state.status = "rendering";
    else if (capped === "directing window" && !state.scenes.length)
      fail(state, LAUNCH_NEVER_REACHED);
    else fail(state, `The director stopped (${capped}) without a film.`);
  }
  await save();
}

function isAbort(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

async function renderParts(
  input: LaunchDirectorInput,
  state: LaunchState,
  now: () => number,
): Promise<void> {
  const pending = () =>
    launchPartsNeeded(state.scenes).filter(
      (part) => !state.rendered.includes(part.name),
    );
  const estimate = (frames: number) =>
    PART_OVERHEAD_MS +
    (frames /
      (state.renderMs > 0
        ? state.framesRendered / (state.renderMs / 1000)
        : ASSUMED_RENDER_FPS)) *
      1000;
  const fits = (frames: number) => input.deadlineMs - now() >= estimate(frames);
  // The browser is this instance's heavy work: it is given back every few
  // parts so a settlement waiting on the same instance gets its turn.
  for (;;) {
    const next = pending()[0];
    if (!next || !fits(next.frames)) break;
    let failure: string | null = null;
    await input.withBrowser(
      async (browser) => {
        const sliceEndsAt = now() + LAUNCH_RENDER_SLICE_MS;
        let rendered = 0;
        for (const part of pending()) {
          if (!fits(part.frames)) return;
          if (rendered > 0 && now() >= sliceEndsAt) return;
          const startedAt = now();
          try {
            const bytes = await renderLaunchPart(
              browser,
              part.scene,
              part.frames,
              input.assets,
            );
            await input.store.put(
              part.name,
              bytes,
              part.name.endsWith(".mp4") ? "video/mp4" : "video/quicktime",
            );
          } catch (error) {
            failure = `Scene ${part.scene.id} did not render: ${String(error).slice(0, 300)}`;
            return;
          }
          rendered += 1;
          state.rendered.push(part.name);
          state.framesRendered += part.frames;
          state.renderMs += now() - startedAt;
          await saveLaunchState(input.store, state);
        }
      },
      AbortSignal.timeout(Math.max(1, input.deadlineMs - now())),
    );
    if (failure) {
      fail(state, failure);
      break;
    }
  }
  if (state.status !== "failed" && !pending().length) state.status = "ready";
  await saveLaunchState(input.store, state);
}
