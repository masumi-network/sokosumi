import { MockLanguageModelV3 } from "ai/test";
import type { Browser } from "puppeteer-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  LAUNCH_GIVE_UP_MS,
  LAUNCH_NEVER_REACHED,
  LAUNCH_SHEET_NAME,
  type LaunchPlan,
  type LaunchScene,
  type LaunchState,
  type LaunchStore,
  launchPartsNeeded,
  newLaunchState,
  noLaunchSpend,
  readLaunchState,
  saveLaunchState,
} from "./launch-film";
import {
  advanceLaunchFilm,
  LAUNCH_DIRECT_WINDOW_MS,
  LAUNCH_MAX_STEPS,
  LAUNCH_WRITE_STEP_RESERVE_MS,
} from "./launch-film-director";
import { launchPreviewSheet, renderLaunchPart } from "./launch-film-render";

vi.mock("./launch-film-render", () => ({
  launchPreviewSheet: vi.fn(),
  renderLaunchPart: vi.fn(),
}));

type Answer = Awaited<ReturnType<MockLanguageModelV3["doGenerate"]>>;

const NOW = 1_800_000_000_000;
let clock = NOW;
const plan: LaunchPlan = {
  script: {
    hook: "Art travels.",
    buildUp: "From hand to hand.",
    pivot: "Then a sale meant something new.",
    problem: "You are still at your desk.",
    convergence: "What if the mint ran itself?",
    reveal: "You make it. They choose.",
  },
  voice: "voice.mp3",
  words: [{ word: "Art", start: 0, end: 26 }],
  brief: "Film length: exactly 30 seconds.",
};

/** Twenty html scenes of 1.5 s: a sound 30 s film with twenty parts. */
const scenes = (): LaunchScene[] =>
  Array.from({ length: 20 }, (_, index) => ({
    id: `s${index}`,
    kind: "html" as const,
    durationSec: 1.5,
    html: `<b>${index}</b>`,
  }));

function memoryStore(): LaunchStore & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  return {
    files,
    get: async (name) => files.get(name) ?? null,
    put: async (name, bytes) => void files.set(name, bytes),
  };
}

/** A model that answers each step with the next tool call, and counts them. */
function director(calls: { tool: string; input: unknown }[]) {
  const seen: string[][] = [];
  const model = new MockLanguageModelV3({
    doGenerate: async (options): Promise<Answer> => {
      seen.push((options.tools ?? []).map((tool) => tool.name));
      const call = calls[seen.length - 1];
      if (!call)
        throw new Error("The director was asked for one step too many");
      return {
        content: [
          {
            type: "tool-call",
            toolCallId: `call_${seen.length}`,
            toolName: call.tool,
            input: JSON.stringify(call.input),
          },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_calls" },
        warnings: [],
        usage: {
          inputTokens: {
            total: 1000,
            noCache: 600,
            cacheRead: 400,
            cacheWrite: undefined,
          },
          outputTokens: { total: 200, text: 200, reasoning: undefined },
        },
        providerMetadata: { gateway: { cost: 0.05 } },
      };
    },
  });
  return { model, seen };
}

async function run(options: {
  state?: Partial<LaunchState>;
  calls?: { tool: string; input: unknown }[];
  msLeft?: number;
  maxUsd?: number;
  onBeat?: boolean;
  store?: ReturnType<typeof memoryStore>;
  withBrowser?: <T>(work: (browser: Browser) => Promise<T>) => Promise<T>;
}) {
  const store = options.store ?? memoryStore();
  if (options.state)
    await saveLaunchState(store, {
      ...newLaunchState(noLaunchSpend(), NOW),
      ...options.state,
    });
  const { model, seen } = director(options.calls ?? []);
  const state = await advanceLaunchFilm({
    seconds: 30,
    plan,
    store,
    assets: {},
    pageStrips: [],
    takes: async () => ({}),
    takeSheets: async () => [],
    withBrowser:
      options.withBrowser ?? ((work) => work({} as unknown as Browser)),
    deadlineMs: NOW + (options.msLeft ?? 275_000),
    maxUsd: options.maxUsd ?? 5,
    model: "openai/gpt-6.2-sol",
    onBeat: options.onBeat ?? true,
    languageModel: model,
    now: () => clock,
  });
  return {
    state,
    store,
    seen,
    saved: await readLaunchState(store),
    /** Everything the director was told, instructions included. */
    told: JSON.stringify(model.doGenerateCalls.map((call) => call.prompt)),
  };
}

beforeEach(() => {
  clock = NOW;
  vi.mocked(launchPreviewSheet)
    .mockReset()
    .mockResolvedValue(Buffer.from([7]));
  vi.mocked(renderLaunchPart)
    .mockReset()
    .mockResolvedValue(new Uint8Array([1, 2, 3]));
});

describe("advanceLaunchFilm", () => {
  it("writes, looks, finishes and renders every part, saving the film's real spend", async () => {
    const { state, store, seen } = await run({
      state: {},
      calls: [
        { tool: "write_scenes", input: { scenes: scenes() } },
        { tool: "finish", input: { rationale: "The frames hold up." } },
      ],
    });
    expect(seen).toEqual([
      ["write_scenes"],
      ["write_scenes", "revise_scenes", "finish"],
    ]);
    expect(state).toMatchObject({
      status: "ready",
      finished: "The frames hold up.",
      framesRendered: 720,
      spend: {
        usd: 0.1,
        inputTokens: 2000,
        cachedInputTokens: 800,
        outputTokens: 400,
        steps: 2,
        previews: 1,
        revisions: 0,
      },
    });
    expect(state?.rendered).toHaveLength(20);
    for (const part of launchPartsNeeded(scenes()))
      expect(store.files.has(part.name)).toBe(true);
  });

  it("moves the director's cuts onto the beat before the film is checked and drawn", async () => {
    const offBeat = scenes().map((scene, index) => ({
      ...scene,
      durationSec: index % 2 ? 1.62 : 1.38,
    }));
    const { state } = await run({
      state: {},
      calls: [
        { tool: "write_scenes", input: { scenes: offBeat } },
        { tool: "finish", input: { rationale: "On the beat." } },
      ],
    });
    expect(state?.status).toBe("ready");
    let at = 0;
    for (const scene of state!.scenes) {
      expect((at * 4) % 1).toBeCloseTo(0, 6);
      at += scene.durationSec;
    }
    expect(at).toBeCloseTo(30, 6);
  });

  it("cuts to the voice alone, as before the music, when video music is off", async () => {
    const offBeat = scenes().map((scene, index) => ({
      ...scene,
      durationSec: index % 2 ? 1.62 : 1.38,
    }));
    const calls = [
      { tool: "write_scenes", input: { scenes: offBeat } },
      { tool: "finish", input: { rationale: "On the voice." } },
    ];
    const off = await run({ state: {}, calls, onBeat: false });
    expect(off.state?.scenes.map((scene) => scene.durationSec)).toEqual(
      offBeat.map((scene) => scene.durationSec),
    );
    expect(off.told).not.toMatch(
      /beat of the music|The music has a fixed beat|beats a minute/,
    );
    expect(off.told).toContain("every cut lands on a spoken beat or a breath");

    const on = await run({ state: {}, calls });
    expect(on.told).toContain("every cut lands on a beat of the music");
  });

  it("shows the director why its scenes were refused and counts the scenes it revises", async () => {
    const short = scenes().slice(1);
    const { state, seen } = await run({
      state: {},
      calls: [
        { tool: "write_scenes", input: { scenes: short } },
        {
          tool: "revise_scenes",
          input: { scenes: [{ ...short[0]!, durationSec: 3 }] },
        },
        { tool: "finish", input: { rationale: "Done." } },
      ],
    });
    // Refused scenes get no preview and cannot be finished.
    expect(seen[1]).toEqual(["write_scenes", "revise_scenes"]);
    expect(launchPreviewSheet).toHaveBeenCalledTimes(1);
    expect(state).toMatchObject({ status: "ready", spend: { revisions: 1 } });
  });

  it("resumes directing from a checkpoint without writing the film again", async () => {
    const { state, seen } = await run({
      state: { scenes: scenes() },
      calls: [{ tool: "finish", input: { rationale: "Done." } }],
    });
    expect(seen).toEqual([["write_scenes", "revise_scenes", "finish"]]);
    expect(state?.status).toBe("ready");
  });

  it("resumes rendering with only the parts the checkpoint lacks", async () => {
    const done = launchPartsNeeded(scenes())
      .slice(0, 17)
      .map((part) => part.name);
    const { state, seen } = await run({
      state: { status: "rendering", scenes: scenes(), rendered: done },
    });
    expect(seen).toEqual([]);
    expect(renderLaunchPart).toHaveBeenCalledTimes(3);
    expect(state).toMatchObject({ status: "ready", rendered: { length: 20 } });
  });

  it("starts no model step it cannot finish before the deadline", async () => {
    const { state, seen } = await run({
      state: {},
      msLeft: LAUNCH_WRITE_STEP_RESERVE_MS - 1,
    });
    expect(seen).toEqual([]);
    expect(state?.status).toBe("directing");
  });

  it("renders only the parts that fit before the deadline and keeps the rest for the next run", async () => {
    // 36 frames at the assumed 5 frames a second plus overhead: 17.2 s a part.
    vi.mocked(renderLaunchPart).mockImplementation(async () => {
      clock += 9_000;
      return new Uint8Array([1]);
    });
    const { state } = await run({
      state: { status: "rendering", scenes: scenes() },
      msLeft: 17_500,
    });
    expect(renderLaunchPart).toHaveBeenCalledTimes(1);
    expect(state).toMatchObject({
      status: "rendering",
      rendered: { length: 1 },
    });
    clock = NOW;
    vi.mocked(renderLaunchPart).mockClear();
    const none = await run({
      state: { status: "rendering", scenes: scenes() },
      msLeft: 17_000,
    });
    expect(none.state?.rendered).toEqual([]);
    expect(renderLaunchPart).not.toHaveBeenCalled();
  });

  it("at the spend cap renders the scenes it has when they pass the checks", async () => {
    const { state, seen } = await run({
      state: {
        scenes: scenes(),
        spend: { ...noLaunchSpend(), usd: 5, steps: 6 },
      },
      maxUsd: 5,
    });
    expect(seen).toEqual([]);
    expect(state?.status).toBe("ready");
  });

  it("at the spend cap without a sound film fails, so the commercial is cut the ordinary way", async () => {
    const { state } = await run({
      state: {
        scenes: scenes().slice(1),
        spend: { ...noLaunchSpend(), usd: 5, steps: 6 },
      },
      maxUsd: 5,
    });
    expect(state).toMatchObject({
      status: "failed",
      failure: "The director stopped (spend cap) without a film.",
    });
  });

  it("at the step cap stops revising and renders", async () => {
    const { state, seen } = await run({
      state: {
        scenes: scenes(),
        spend: { ...noLaunchSpend(), steps: LAUNCH_MAX_STEPS },
      },
    });
    expect(seen).toEqual([]);
    expect(state?.status).toBe("ready");
  });

  it("past the directing window stops revising and renders", async () => {
    const { state, seen } = await run({
      state: { scenes: scenes(), startedAt: NOW - LAUNCH_DIRECT_WINDOW_MS - 1 },
    });
    expect(seen).toEqual([]);
    expect(state?.status).toBe("ready");
  });

  it("past the directing window with no scenes fails", async () => {
    const { state } = await run({
      state: { startedAt: NOW - LAUNCH_DIRECT_WINDOW_MS - 1 },
    });
    expect(state?.status).toBe("failed");
  });

  it("gives up a film that was not ready in time", async () => {
    const { saved } = await run({
      state: {
        status: "rendering",
        scenes: scenes(),
        startedAt: NOW - LAUNCH_GIVE_UP_MS - 1,
      },
    });
    expect(saved).toMatchObject({
      status: "failed",
      failure: "The film was not ready in time.",
    });
    expect(renderLaunchPart).not.toHaveBeenCalled();
  });

  it("fails the film when a scene does not render", async () => {
    vi.mocked(renderLaunchPart).mockRejectedValue(
      new Error("Seeking timed out"),
    );
    const { saved } = await run({
      state: { status: "rendering", scenes: scenes() },
    });
    expect(saved?.status).toBe("failed");
    expect(saved?.failure).toContain("Scene s0 did not render");
  });

  it("tells the director when its scenes cannot be drawn, instead of failing", async () => {
    vi.mocked(launchPreviewSheet)
      .mockRejectedValueOnce(new Error("Drawing scene s3 timed out"))
      .mockResolvedValue(Buffer.from([7]));
    const { state, seen } = await run({
      state: { scenes: scenes() },
      calls: [
        { tool: "revise_scenes", input: { scenes: [scenes()[3]!] } },
        { tool: "finish", input: { rationale: "Done." } },
      ],
    });
    expect(seen[0]).toEqual(["write_scenes", "revise_scenes"]);
    expect(state?.status).toBe("ready");
  });

  it("leaves the checkpoint as it was when no browser is free", async () => {
    const store = memoryStore();
    const busy = new Error("BrowserBusy");
    await expect(
      run({
        store,
        state: { status: "rendering", scenes: scenes() },
        withBrowser: () => Promise.reject(busy),
      }),
    ).rejects.toBe(busy);
    expect(await readLaunchState(store)).toMatchObject({
      status: "rendering",
      rendered: [],
    });
  });

  it("gives the browser back between parts, so other work on the instance gets its turn", async () => {
    vi.mocked(renderLaunchPart).mockImplementation(async () => {
      clock += 9_000;
      return new Uint8Array([1]);
    });
    const holds: number[] = [];
    const { state } = await run({
      state: { status: "rendering", scenes: scenes() },
      msLeft: 600_000,
      withBrowser: async (work) => {
        const before = vi.mocked(renderLaunchPart).mock.calls.length;
        const result = await work({} as unknown as Browser);
        holds.push(vi.mocked(renderLaunchPart).mock.calls.length - before);
        return result;
      },
    });
    expect(state).toMatchObject({ status: "ready", rendered: { length: 20 } });
    // 9 s a part against a 20 s slice: three parts a hold, never all twenty.
    expect(holds).toEqual([3, 3, 3, 3, 3, 3, 2]);
  });

  it("records the spend of a step that threw before it passes the error on", async () => {
    const store = memoryStore();
    await expect(
      run({
        store,
        state: {},
        calls: [{ tool: "write_scenes", input: { scenes: scenes() } }],
      }),
    ).rejects.toThrow();
    const saved = await readLaunchState(store);
    // The step that answered, and the one that threw at what it was held for.
    expect(saved?.spend.steps).toBe(2);
    expect(saved?.spend.usd).toBeGreaterThan(0.05);
    expect(saved?.pendingStepUsd).toBeUndefined();
  });

  it("marks a step as started before the model is called and counts a killed one in full on resume", async () => {
    const store = memoryStore();
    const marks: (number | undefined)[] = [];
    const put = store.put;
    store.put = async (name, bytes, contentType) => {
      if (name === "state.json")
        marks.push(
          (JSON.parse(Buffer.from(bytes).toString()) as LaunchState)
            .pendingStepUsd,
        );
      await put(name, bytes, contentType);
    };
    const { state } = await run({
      store,
      state: { scenes: scenes() },
      calls: [{ tool: "finish", input: { rationale: "Done." } }],
    });
    expect(marks.some((mark) => (mark ?? 0) > 0)).toBe(true);
    expect(state?.pendingStepUsd).toBeUndefined();

    // A run killed inside a step leaves the mark: the next run charges it.
    const resumed = await run({
      state: { status: "rendering", scenes: scenes(), pendingStepUsd: 0.75 },
    });
    expect(resumed.state).toMatchObject({
      status: "ready",
      spend: { usd: 0.75, steps: 1 },
    });
    expect(resumed.state?.pendingStepUsd).toBeUndefined();
  });

  it("says so when no director run reached a film before its window closed", async () => {
    const waiting = await run({
      state: { startedAt: NOW - LAUNCH_DIRECT_WINDOW_MS - 1 },
    });
    expect(waiting.state?.failure).toBe(LAUNCH_NEVER_REACHED);
    const late = await run({
      state: { startedAt: NOW - LAUNCH_GIVE_UP_MS - 1 },
    });
    expect(late.state?.failure).toBe(LAUNCH_NEVER_REACHED);
  });

  it("does nothing for a film that is ready, failed or has no checkpoint", async () => {
    expect((await run({})).state).toBeNull();
    const ready = await run({ state: { status: "ready", scenes: scenes() } });
    expect(ready.state?.status).toBe("ready");
    expect(renderLaunchPart).not.toHaveBeenCalled();
    expect(ready.store.files.has(LAUNCH_SHEET_NAME)).toBe(false);
  });
});
