import { simulateReadableStream, tool } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildTurnToolSet } from "../lib/soko-bot/deferred-tools";
import {
  classifyCoreToolError,
  TypedToolError,
} from "../lib/soko-bot/tool-errors";
import { turnTokenBudget } from "../lib/soko-bot/turn-budget";
import { runTurnLoop, type TurnLoopPlan } from "./loop";
import {
  FOREGROUND_BOUNCED_TIME_UP_PROMPT,
  FOREGROUND_TIME_UP_PROMPT,
  KEEP_GOING_PROMPT,
  REPORT_RESERVE_MS,
  TIME_UP_PROMPT,
  UNSENT_DRAFT_REPLY_REMINDER,
} from "./rounds";
import type { TurnStallEvent } from "./stall-detector";

const MINUTE = 60_000;
const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

type Answer = Awaited<ReturnType<MockLanguageModelV3["doGenerate"]>>;
type Streamed = Awaited<ReturnType<MockLanguageModelV3["doStream"]>>;
type StreamPart =
  Streamed["stream"] extends ReadableStream<infer Part> ? Part : never;

/** A generate-style answer as the stream the loop reads. */
function streamOf({ content, finishReason, usage }: Answer): Streamed {
  const parts = content.flatMap((part, index): StreamPart[] => {
    const id = String(index);
    if (part.type === "text")
      return [
        { type: "text-start", id },
        { type: "text-delta", id, delta: part.text },
        { type: "text-end", id },
      ];
    return part.type === "tool-call" ? [part] : [];
  });
  return {
    stream: simulateReadableStream({
      chunks: [...parts, { type: "finish", finishReason, usage }],
    }),
  };
}

/** A model that keeps working and never says DONE until told time is up. */
function tirelessModel(clock: { now: number }) {
  const calls: { at: number; toolChoice: unknown; lastUser: string }[] = [];
  const answer = async (
    options: Parameters<MockLanguageModelV3["doStream"]>[0],
  ): Promise<Answer> => {
    const last = options.prompt.findLast((m) => m.role === "user");
    const lastUser =
      last && Array.isArray(last.content)
        ? last.content.map((p) => ("text" in p ? p.text : "")).join("")
        : "";
    calls.push({ at: clock.now, toolChoice: options.toolChoice, lastUser });
    clock.now += 4 * MINUTE;
    if (options.toolChoice?.type === "none")
      return {
        content: [
          { type: "text", text: "DONE: filled 12 of 30 rows; 18 left." },
        ],
        finishReason: { unified: "stop", raw: "stop" },
        warnings: [],
        usage,
      };
    return {
      content: [
        {
          type: "tool-call",
          toolCallId: `call_${calls.length}`,
          toolName: "work",
          input: "{}",
        },
      ],
      finishReason: { unified: "tool-calls", raw: "tool_calls" },
      warnings: [],
      usage,
    };
  };
  const model = new MockLanguageModelV3({
    doStream: async (options) => streamOf(await answer(options)),
  });
  return { model, calls };
}

const tools = {
  work: tool({
    inputSchema: z.object({}),
    execute: async () => "saved a batch",
  }),
};

describe("runTurnLoop", () => {
  it("shows the pictures sent with the message on every step", async () => {
    let calls = 0;
    const prompts: unknown[] = [];
    const model = new MockLanguageModelV3({
      doStream: async (options) => {
        prompts.push(options.prompt.find((m) => m.role === "user")?.content);
        calls += 1;
        return streamOf(
          calls === 1
            ? {
                content: [
                  {
                    type: "tool-call",
                    toolCallId: "call_1",
                    toolName: "work",
                    input: "{}",
                  },
                ],
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                warnings: [],
                usage,
              }
            : {
                content: [{ type: "text", text: "A blue desk." }],
                finishReason: { unified: "stop", raw: "stop" },
                warnings: [],
                usage,
              },
        );
      },
    });
    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "What is this?",
      pictures: [{ mediaType: "image/jpeg", data: "QUJD" }],
      tools,
      maxSteps: 5,
      background: false,
      deadline: Date.now() + 5 * MINUTE,
      stopped: new AbortController().signal,
    });
    expect(result.text).toBe("A blue desk.");
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts)
      expect(prompt).toMatchObject([
        { type: "text", text: "What is this?" },
        { type: "file", mediaType: "image/jpeg" },
      ]);
  });

  it("stops a background run before its deadline and posts its report", async () => {
    const clock = { now: 0 };
    const deadline = 20 * MINUTE;
    const { model, calls } = tirelessModel(clock);

    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "Fill the table.",
      tools,
      maxSteps: 500,
      background: true,
      deadline,
      stopped: new AbortController().signal,
      now: () => clock.now,
    });

    expect(result.text).toBe("filled 12 of 30 rows; 18 left.");
    const final = calls.at(-1);
    expect(final?.toolChoice).toEqual({ type: "none" });
    expect(final?.lastUser).toBe(TIME_UP_PROMPT);
    expect(final?.at).toBeGreaterThanOrEqual(deadline - REPORT_RESERVE_MS);
    expect(final?.at).toBeLessThan(deadline);
    expect(calls.slice(0, -1).every((call) => call.toolChoice !== "none")).toBe(
      true,
    );
  });

  it("shows a nudged background run the tool calls it already made", async () => {
    const stream = (
      content: Answer["content"],
      finish: "stop" | "tool-calls",
    ) =>
      streamOf({
        content,
        finishReason: { unified: finish, raw: finish },
        warnings: [],
        usage,
      });
    const model = new MockLanguageModelV3({
      doStream: async ({ prompt }) => {
        const roles = prompt.map((message) => message.role);
        if (!roles.includes("tool"))
          return stream(
            [
              {
                type: "tool-call",
                toolCallId: "call_1",
                toolName: "work",
                input: "{}",
              },
            ],
            "tool-calls",
          );
        return roles.at(-1) === "tool"
          ? stream([{ type: "text", text: "The draft is saved." }], "stop")
          : stream([{ type: "text", text: "DONE: saved one draft." }], "stop");
      },
    });
    let worked = 0;

    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "Save one draft.",
      tools: {
        work: tool({
          inputSchema: z.object({}),
          execute: async () => {
            worked += 1;
            return "saved a draft";
          },
        }),
      },
      maxSteps: 50,
      background: true,
      deadline: 60 * MINUTE,
      stopped: new AbortController().signal,
      now: () => 0,
    });

    expect(result.text).toBe("saved one draft.");
    expect(worked).toBe(1);
    expect(
      model.doStreamCalls.at(-1)?.prompt.map((message) => message.role),
    ).toEqual(["system", "user", "assistant", "tool", "assistant", "user"]);
  });

  it("takes a follow-up's JSON answer with DONE in its message as the report", async () => {
    // Prod turn 01a1fbce…: the follow-up of an ask_coworker wait_for. Its
    // first answer relayed Hannah's reply; the nudge it got instead turned
    // into "Shared Hannah's reply…", which the claim check withheld.
    const answers = [
      JSON.stringify({
        kind: "REPORT",
        message:
          "DONE: Hannah says her day's been productive: she wrapped up a few research tasks on agentic commerce.",
        question: null,
        observationToolCallIds: [],
      }),
      JSON.stringify({
        kind: "REPORT",
        message: "DONE: Shared Hannah's reply with Patrick in this chat.",
        question: null,
        observationToolCallIds: [],
      }),
    ];
    const model = new MockLanguageModelV3({
      doStream: async () =>
        streamOf({
          content: [{ type: "text", text: answers.shift() ?? "" }],
          finishReason: { unified: "stop", raw: "stop" },
          warnings: [],
          usage,
        }),
    });

    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message:
        "Follow-up: something you were waiting for is done.\nNew in the chat:\n- Hannah: Day's been productive.\n\nYour plan: Share Hannah's reply with Patrick in this chat.",
      tools,
      maxSteps: 50,
      background: true,
      deadline: 60 * MINUTE,
      stopped: new AbortController().signal,
      now: () => 0,
    });

    expect(model.doStreamCalls).toHaveLength(1);
    expect(JSON.parse(result.text).message).toBe(
      "Hannah says her day's been productive: she wrapped up a few research tasks on agentic commerce.",
    );
  });

  it("answers a chat turn once, without the report round", async () => {
    const clock = { now: 0 };
    const model = new MockLanguageModelV3({
      doStream: async () =>
        streamOf({
          content: [{ type: "text", text: "Hi Patrick." }],
          finishReason: { unified: "stop", raw: "stop" },
          warnings: [],
          usage,
        }),
    });

    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "hi",
      tools,
      maxSteps: 50,
      background: false,
      deadline: 60 * MINUTE,
      stopped: new AbortController().signal,
      now: () => clock.now,
    });

    expect(result.text).toBe("Hi Patrick.");
    expect(model.doStreamCalls).toHaveLength(1);
  });

  it.each([
    ["google/gemini-2.5-flash-lite", undefined],
    ["google/gemini-3.6-flash", { thinkingConfig: { includeThoughts: true } }],
  ])(
    "sends the Google reasoning summary options for %s",
    async (modelId, google) => {
      const model = new MockLanguageModelV3({
        modelId,
        doStream: async () =>
          streamOf({
            content: [{ type: "text", text: "Hi." }],
            finishReason: { unified: "stop", raw: "stop" },
            warnings: [],
            usage,
          }),
      });

      await runTurnLoop({
        model,
        system: "You are a bot.",
        message: "hi",
        tools: {},
        maxSteps: 1,
        background: false,
        deadline: MINUTE,
        stopped: new AbortController().signal,
        now: () => 0,
      });

      expect(model.doStreamCalls[0]?.providerOptions?.google).toEqual(google);
    },
  );

  it("reports each step's reasoning summary as the step ends", async () => {
    let call = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => {
        call += 1;
        const reasoning: StreamPart[] = [
          { type: "reasoning-start", id: "r" },
          { type: "reasoning-delta", id: "r", delta: ` Thought ${call}. ` },
          { type: "reasoning-end", id: "r" },
          { type: "reasoning-start", id: "r2" },
          { type: "reasoning-delta", id: "r2", delta: "Next." },
          { type: "reasoning-end", id: "r2" },
        ];
        const answer = streamOf(
          call === 1
            ? {
                content: [
                  {
                    type: "tool-call",
                    toolCallId: "call_1",
                    toolName: "work",
                    input: "{}",
                  },
                ],
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                warnings: [],
                usage,
              }
            : {
                content: [{ type: "text", text: "Done." }],
                finishReason: { unified: "stop", raw: "stop" },
                warnings: [],
                usage,
              },
        );
        const parts: StreamPart[] = [];
        for await (const part of answer.stream) parts.push(part);
        return {
          stream: simulateReadableStream({ chunks: [...reasoning, ...parts] }),
        };
      },
    });
    const told: string[] = [];

    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "hi",
      tools,
      maxSteps: 50,
      background: false,
      deadline: 60 * MINUTE,
      stopped: new AbortController().signal,
      onReasoning: async (summary) => {
        told.push(summary);
      },
      now: () => 0,
    });

    expect(result.text).toBe("Done.");
    // One paragraph per summary part, not run together.
    expect(told).toEqual(["Thought 1.\n\nNext.", "Thought 2.\n\nNext."]);
  });

  it("answers a chat turn that ran out of steps mid-work, in one call without tools", async () => {
    const clock = { now: 0 };
    const { model, calls } = tirelessModel(clock);

    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "Fill the table.",
      tools,
      maxSteps: 3,
      background: false,
      deadline: 60 * MINUTE,
      stopped: new AbortController().signal,
      now: () => clock.now,
    });

    expect(calls).toHaveLength(4);
    expect(calls.at(-1)?.toolChoice).toEqual({ type: "none" });
    expect(calls.at(-1)?.lastUser).toBe(FOREGROUND_TIME_UP_PROMPT);
    expect(result.text).toContain("filled 12 of 30 rows");
  });

  it("stops a run at its token budget and reports", async () => {
    const clock = { now: 0 };
    const { model, calls } = tirelessModel(clock);

    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "Fill the table.",
      tools,
      maxSteps: 500,
      budget: turnTokenBudget(25, 10),
      background: true,
      deadline: 600 * MINUTE,
      stopped: new AbortController().signal,
      now: () => clock.now,
    });

    // 10 input tokens a step: a third would pass 25, so two run, then the report.
    expect(calls).toHaveLength(3);
    expect(calls.at(-1)?.lastUser).toBe(TIME_UP_PROMPT);
    expect(result.text).toBe("filled 12 of 30 rows; 18 left.");
  });

  it("shares one budget between a turn's parts and its main loop, and still reports", async () => {
    const clock = { now: 0 };
    const budget = turnTokenBudget(45, 10);
    const part = tirelessModel(clock);
    const main = tirelessModel(clock);
    const loop = (model: typeof part.model, maxSteps: number) =>
      runTurnLoop({
        model,
        system: "You are a bot.",
        message: "Work.",
        tools,
        maxSteps,
        budget,
        background: false,
        deadline: 600 * MINUTE,
        stopped: new AbortController().signal,
        now: () => clock.now,
      });

    await loop(part.model, 4);
    expect(budget.used).toBeGreaterThanOrEqual(40);
    const result = await loop(main.model, 500);

    // The parts spent the allowance: the main loop only writes its answer.
    expect(main.calls).toHaveLength(1);
    expect(main.calls.at(-1)?.toolChoice).toEqual({ type: "none" });
    expect(result.text).toContain("filled 12 of 30 rows");
  });

  it.each([
    // Codex rounds 8 and 13: limit 25 with two parts; limit 10 with three.
    [25, 2],
    [10, 3],
  ])(
    "admits %i tokens' worth of work across %i parts at once, and the turn alone writes the one wrap-up",
    async (limit, parts) => {
      const clock = { now: 0 };
      const budget = turnTokenBudget(limit, 10);
      const models = Array.from({ length: parts }, () => tirelessModel(clock));
      const main = tirelessModel(clock);
      const loop = (model: typeof main.model, part: boolean) =>
        runTurnLoop({
          model,
          system: "You are a bot.",
          message: "Work.",
          tools,
          maxSteps: 500,
          budget,
          part,
          background: false,
          deadline: 600 * MINUTE,
          stopped: new AbortController().signal,
          now: () => clock.now,
        });

      const handOvers = await Promise.all(
        models.map(({ model }) => loop(model, true)),
      );
      const result = await loop(main.model, false);

      const all = [...models.flatMap(({ calls }) => calls), ...main.calls];
      const wrapUps = all.filter(
        (call) => (call.toolChoice as { type?: string })?.type === "none",
      );
      // One wrap-up, the turn's; a part out of budget makes no call.
      expect(wrapUps).toHaveLength(1);
      expect(main.calls).toEqual([wrapUps[0]]);
      expect(
        handOvers.filter((handOver) =>
          handOver.text.includes("This part stopped before it finished"),
        ).length,
      ).toBeGreaterThan(0);
      expect(result.text).toContain("filled 12 of 30 rows");
      // Within the allowance plus the one reserved wrap-up step.
      expect(budget.used).toBeLessThanOrEqual(limit + 10);
      expect(budget.reserved).toBe(0);
    },
  );

  it("lets parts that reach their step ceiling hand back without a report of their own", async () => {
    // Codex round 16: three parts at 12 steps each, 10 tokens a step, on a
    // 370-token allowance made three part reports and the turn's fourth.
    const clock = { now: 0 };
    const budget = turnTokenBudget(370, 10);
    const models = Array.from({ length: 3 }, () => tirelessModel(clock));
    const main = tirelessModel(clock);
    const loop = (model: typeof main.model, part: boolean, maxSteps: number) =>
      runTurnLoop({
        model,
        system: "You are a bot.",
        message: "Work.",
        tools,
        maxSteps,
        budget,
        part,
        background: false,
        deadline: 6_000 * MINUTE,
        stopped: new AbortController().signal,
        now: () => clock.now,
      });

    await Promise.all(models.map(({ model }) => loop(model, true, 12)));
    await loop(main.model, false, 500);

    const wrapUps = [
      ...models.flatMap(({ calls }) => calls),
      ...main.calls,
    ].filter((call) => (call.toolChoice as { type?: string })?.type === "none");
    expect(wrapUps).toHaveLength(1);
    expect(main.calls.at(-1)?.toolChoice).toEqual({ type: "none" });
    // 36 part steps, the turn's own steps up to the limit, one wrap-up.
    expect(budget.used).toBeLessThanOrEqual(370 + 10);
  });

  it("ends on the step whose tool said so, without a closing step", async () => {
    const clock = { now: 0 };
    const model = new MockLanguageModelV3({
      doStream: async () =>
        streamOf({
          content: [
            {
              type: "tool-call",
              toolCallId: "call_1",
              toolName: "save",
              input: "{}",
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          warnings: [],
          usage,
        }),
    });

    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "Save the essentials",
      tools: {
        save: tool({
          inputSchema: z.object({}),
          execute: async () => ({ endTurn: "Scheduling for everyone" }),
        }),
      },
      maxSteps: 50,
      background: false,
      deadline: 60 * MINUTE,
      stopped: new AbortController().signal,
      now: () => clock.now,
    });

    expect(model.doStreamCalls).toHaveLength(1);
    expect(JSON.parse(result.text).message).toBe("Scheduling for everyone");
  });

  it("offers the full save tool on the round after a short-form call", async () => {
    const offered: string[][] = [];
    const keys: unknown[] = [];
    const saved: unknown[] = [];
    const stream = (
      content: Answer["content"],
      finish: "stop" | "tool-calls",
    ) =>
      streamOf({
        content,
        finishReason: { unified: finish, raw: finish },
        warnings: [],
        usage,
      });
    const model = new MockLanguageModelV3({
      doStream: async ({ tools: sent, prompt, providerOptions }) => {
        const schema = sent?.find((t) => t.name === "save_strategy") as
          | { inputSchema: { properties?: Record<string, unknown> } }
          | undefined;
        offered.push(Object.keys(schema?.inputSchema.properties ?? {}));
        keys.push(providerOptions?.openai?.promptCacheKey);
        const results = prompt.filter((m) => m.role === "tool").length;
        if (results === 0)
          return stream(
            [
              {
                type: "tool-call",
                toolCallId: "short",
                toolName: "save_strategy",
                input: JSON.stringify({ shortForm: true, what: "move a post" }),
              },
            ],
            "tool-calls",
          );
        if (results === 1)
          return stream(
            [
              {
                type: "tool-call",
                toolCallId: "full",
                toolName: "save_strategy",
                input: JSON.stringify({ part: "pieces" }),
              },
            ],
            "tool-calls",
          );
        return stream([{ type: "text", text: "Moved it." }], "stop");
      },
    });

    const result = await runTurnLoop({
      model,
      system: "You are Cuso.",
      message: "Move Friday's post to Monday.",
      tools: {
        save_strategy: tool({
          inputSchema: z.object({ part: z.string() }),
          execute: async (input: unknown) => {
            saved.push(input);
            return { saved: true };
          },
        }),
      },
      maxSteps: 10,
      background: false,
      deadline: Date.now() + 10 * MINUTE,
      stopped: new AbortController().signal,
      shortForms: ["save_strategy"],
      cacheKey: "cmo-v24:short",
      fullCacheKey: "cmo-v24:full",
    });

    expect(result.text).toBe("Moved it.");
    expect(offered[0]).toEqual(["shortForm", "what"]);
    expect(offered.slice(1).every((keys) => keys.includes("part"))).toBe(true);
    // Each tool set has its own prefix, so its own cache key.
    expect(keys[0]).toBe("cmo-v24:short");
    expect(keys.slice(1).every((key) => key === "cmo-v24:full")).toBe(true);
    expect(saved).toEqual([
      { shortForm: true, what: "move a post" },
      { part: "pieces" },
    ]);
  });

  it.each([
    ["tokens", { inputTokenBudget: 10, advanceMs: 0 }],
    ["time", { inputTokenBudget: undefined, advanceMs: 9 * MINUTE }],
  ])(
    "gives a short-form call that spends the last %s no second round, and still answers",
    async (_limit, edge) => {
      const clock = { now: 0 };
      const calls: { toolChoice: unknown; keys: string[] }[] = [];
      const model = new MockLanguageModelV3({
        doStream: async ({ tools: sent, toolChoice }) => {
          const schema = sent?.find((t) => t.name === "save_strategy") as
            | { inputSchema: { properties?: Record<string, unknown> } }
            | undefined;
          calls.push({
            toolChoice,
            keys: Object.keys(schema?.inputSchema.properties ?? {}),
          });
          clock.now += edge.advanceMs;
          return streamOf(
            toolChoice?.type === "none"
              ? {
                  content: [{ type: "text", text: "I'll save it next." }],
                  finishReason: { unified: "stop", raw: "stop" },
                  warnings: [],
                  usage,
                }
              : {
                  content: [
                    {
                      type: "tool-call",
                      toolCallId: "short",
                      toolName: "save_strategy",
                      input: JSON.stringify({ shortForm: true, what: "x" }),
                    },
                  ],
                  finishReason: { unified: "tool-calls", raw: "tool_calls" },
                  warnings: [],
                  usage,
                },
          );
        },
      });

      const result = await runTurnLoop({
        model,
        system: "You are Cuso.",
        message: "Move Friday's post to Monday.",
        tools: {
          save_strategy: tool({
            inputSchema: z.object({ part: z.string() }),
            execute: async () => ({ saved: false }),
          }),
        },
        maxSteps: 10,
        budget:
          edge.inputTokenBudget === undefined
            ? undefined
            : turnTokenBudget(edge.inputTokenBudget, 1),
        background: false,
        deadline: 10 * MINUTE,
        stopped: new AbortController().signal,
        now: () => clock.now,
        shortForms: ["save_strategy"],
      });

      expect(calls).toHaveLength(2);
      expect(calls[0]?.keys).toEqual(["shortForm", "what"]);
      expect(calls[1]?.toolChoice).toEqual({ type: "none" });
      expect(result.text).toBe("I'll save it next.");
    },
  );

  it("keeps a skill read early in a long turn whole, so its last rule still reaches the model", async () => {
    const skill = `# Strategy\n${"rule ".repeat(10_000)}LAST RULE: never post on Sundays.`;
    const prompts: string[] = [];
    let step = 0;
    const model = new MockLanguageModelV3({
      doStream: async ({ prompt }) => {
        prompts.push(JSON.stringify(prompt));
        step += 1;
        const call = (toolName: string, input: object) =>
          streamOf({
            content: [
              {
                type: "tool-call",
                toolCallId: `c${step}`,
                toolName,
                input: JSON.stringify(input),
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            warnings: [],
            usage,
          });
        if (step === 1) return call("read_skill", { skill: "cmo-strategy" });
        if (step <= 24) return call("work", {});
        return streamOf({
          content: [{ type: "text", text: "No Sunday posts." }],
          finishReason: { unified: "stop", raw: "stop" },
          warnings: [],
          usage,
        });
      },
    });

    await runTurnLoop({
      model,
      system: "You are Cuso.",
      message: "Plan the week.",
      tools: {
        read_skill: tool({
          inputSchema: z.object({ skill: z.string() }),
          execute: async () => ({ content: skill }),
        }),
        work: tool({
          inputSchema: z.object({}),
          execute: async () => ({ rows: "x".repeat(5_000) }),
        }),
      },
      maxSteps: 40,
      background: false,
      deadline: 60 * MINUTE,
      stopped: new AbortController().signal,
      now: () => 0,
    });

    const last = prompts.at(-1) ?? "";
    expect(last).toContain("LAST RULE: never post on Sundays.");
    expect(last).toContain("shortened to save room");
  });
});

describe("the done check (planLoop)", () => {
  /** A model that answers in text every time; the user prompts it saw. */
  function answeringModel() {
    const seen: string[] = [];
    const model = new MockLanguageModelV3({
      doStream: async (options) => {
        const last = options.prompt.findLast((m) => m.role === "user");
        seen.push(
          last && Array.isArray(last.content)
            ? last.content.map((p) => ("text" in p ? p.text : "")).join("")
            : "",
        );
        return streamOf({
          content: [{ type: "text", text: `Answer ${seen.length}.` }],
          finishReason: { unified: "stop", raw: "stop" },
          warnings: [],
          usage,
        });
      },
    });
    return { model, seen };
  }

  const loopInput = (
    model: MockLanguageModelV3,
    // A plan from earlier in the request, unless a test says otherwise.
    plan: Omit<TurnLoopPlan, "inherited" | "changeTools"> &
      Partial<Pick<TurnLoopPlan, "inherited" | "changeTools">>,
    extra: Partial<Parameters<typeof runTurnLoop>[0]> = {},
  ) => ({
    model,
    system: "You are a bot.",
    message: "Do the three things.",
    tools,
    maxSteps: 50,
    background: false,
    deadline: 60 * MINUTE,
    stopped: new AbortController().signal,
    now: () => 0,
    plan: { inherited: true, changeTools: new Set(["work"]), ...plan },
    ...extra,
  });

  it("sends a foreground answer back once while the plan has open steps", async () => {
    const { model, seen } = answeringModel();
    const drafts: string[] = [];
    const result = await runTurnLoop(
      loopInput(model, {
        doneCheck: async (draft) => {
          drafts.push(draft);
          return "Your plan still lists open steps: s2.";
        },
        openSteps: async () => null,
      }),
    );
    expect(drafts).toEqual(["Answer 1."]);
    expect(seen).toEqual([
      "Do the three things.",
      "Your plan still lists open steps: s2.",
    ]);
    expect(result.text).toBe("Answer 2.");
  });

  it("asks Core nothing on a turn with no plan, until the turn writes one", async () => {
    let asked = 0;
    const plan = {
      inherited: false,
      doneCheck: async () => {
        asked += 1;
        return null;
      },
      openSteps: async () => {
        asked += 1;
        return null;
      },
    };
    await runTurnLoop(loopInput(answeringModel().model, plan));
    expect(asked).toBe(0);

    // The same turn after an update_plan call asks once it answers.
    let calls = 0;
    const planning = new MockLanguageModelV3({
      doStream: async () => {
        calls += 1;
        return streamOf(
          calls === 1
            ? {
                content: [
                  {
                    type: "tool-call",
                    toolCallId: "plan_1",
                    toolName: "update_plan",
                    input: "{}",
                  },
                ],
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                warnings: [],
                usage,
              }
            : {
                content: [{ type: "text", text: "Planned." }],
                finishReason: { unified: "stop", raw: "stop" },
                warnings: [],
                usage,
              },
        );
      },
    });
    await runTurnLoop(
      loopInput(planning, plan, {
        tools: {
          ...tools,
          update_plan: tool({
            inputSchema: z.object({}),
            execute: async () => ({ revision: 1 }),
          }),
        },
      }),
    );
    expect(asked).toBe(1);
  });

  it("keeps the finished answer when Core's check used up the turn's time", async () => {
    const clock = { now: 0 };
    const { model } = answeringModel();
    const result = await runTurnLoop(
      loopInput(
        model,
        {
          doneCheck: async () => {
            // The check answers, but only after the round's time is gone.
            clock.now = 59 * MINUTE;
            return "Go back.";
          },
          openSteps: async () => null,
        },
        { now: () => clock.now },
      ),
    );
    expect(result.text).toBe("Answer 1.");
    expect(model.doStreamCalls).toHaveLength(1);
  });

  it("does not ask when the tokens left would not cover the round and a wrap-up", async () => {
    let asked = 0;
    const plan = {
      doneCheck: async () => {
        asked += 1;
        return "Go back.";
      },
      openSteps: async () => null,
    };
    // 10 tokens spent, steps reserve 100: 140 left is less than two steps.
    const { model } = answeringModel();
    const result = await runTurnLoop(
      loopInput(model, plan, { budget: turnTokenBudget(150, 100) }),
    );
    expect(asked).toBe(0);
    expect(result.text).toBe("Answer 1.");
  });

  /** Text first, then each answer in turn: tool calls or text. */
  function scriptedModel(answers: ("tool" | string | Error)[]) {
    let calls = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => {
        const answer = answers[Math.min(calls, answers.length - 1)];
        calls += 1;
        if (answer instanceof Error) throw answer;
        return streamOf(
          answer === "tool"
            ? {
                content: [
                  {
                    type: "tool-call",
                    toolCallId: `call_${calls}`,
                    toolName: "work",
                    input: "{}",
                  },
                ],
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                warnings: [],
                usage,
              }
            : {
                content: [{ type: "text", text: answer }],
                finishReason: { unified: "stop", raw: "stop" },
                warnings: [],
                usage,
              },
        );
      },
    });
    return { model, calls: () => calls };
  }
  const goBack = {
    doneCheck: async () => "Go back.",
    openSteps: async () => null,
  };

  it("takes the extra round's answer when it saved and answered on its last step", async () => {
    const { model } = scriptedModel([
      "The note still needs saving.",
      "tool",
      "The note is saved in Files.",
    ]);
    const result = await runTurnLoop(loopInput(model, goBack, { maxSteps: 3 }));
    expect(result.text).toBe("The note is saved in Files.");
  });

  it("writes the answer anew when the extra round saved and then failed", async () => {
    let calls = 0;
    let saved = 0;
    const model = new MockLanguageModelV3({
      doStream: async (options) => {
        calls += 1;
        if (options.toolChoice?.type === "none")
          return streamOf({
            content: [{ type: "text", text: "The note is saved in Files." }],
            finishReason: { unified: "stop", raw: "stop" },
            warnings: [],
            usage,
          });
        if (calls === 1)
          return streamOf({
            content: [{ type: "text", text: "The note still needs saving." }],
            finishReason: { unified: "stop", raw: "stop" },
            warnings: [],
            usage,
          });
        if (calls === 2)
          return streamOf({
            content: [
              {
                type: "tool-call",
                toolCallId: "save_1",
                toolName: "work",
                input: "{}",
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            warnings: [],
            usage,
          });
        throw new Error("provider down");
      },
    });
    const result = await runTurnLoop(
      loopInput(model, goBack, {
        tools: {
          work: tool({
            inputSchema: z.object({}),
            execute: async () => {
              saved += 1;
              return "saved";
            },
          }),
        },
      }),
    );
    expect(saved).toBe(1);
    expect(result.text).toBe("The note is saved in Files.");
  });

  /** Stale reply, then one tool call, then every model call fails. */
  const failingAfterTool = () => {
    let calls = 0;
    return new MockLanguageModelV3({
      doStream: async () => {
        calls += 1;
        if (calls === 1)
          return streamOf({
            content: [{ type: "text", text: "The note still needs saving." }],
            finishReason: { unified: "stop", raw: "stop" },
            warnings: [],
            usage,
          });
        if (calls === 2)
          return streamOf({
            content: [
              {
                type: "tool-call",
                toolCallId: "call_2",
                toolName: "work",
                input: "{}",
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            warnings: [],
            usage,
          });
        throw new Error("provider down");
      },
    });
  };
  const workTool = {
    work: tool({ inputSchema: z.object({}), execute: async () => "saved" }),
  };

  it("leaves the answer to Core's receipts when a change ran and the wrap-up failed too", async () => {
    const result = await runTurnLoop(
      loopInput(failingAfterTool(), goBack, { tools: workTool }),
    );
    expect(result).toEqual({ text: "", finishReason: "error" });
  });

  it("tracks a deferred write invoked via call_tool in plan.changeTools", async () => {
    let calls = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => {
        calls += 1;
        if (calls === 1)
          return streamOf({
            content: [{ type: "text", text: "The note still needs saving." }],
            finishReason: { unified: "stop", raw: "stop" },
            warnings: [],
            usage,
          });
        if (calls === 2)
          return streamOf({
            content: [
              {
                type: "tool-call",
                toolCallId: "call_deferred",
                toolName: "call_tool",
                input: JSON.stringify({ name: "work", input: {} }),
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            warnings: [],
            usage,
          });
        throw new Error("provider down");
      },
    });
    const deferredTool = {
      call_tool: tool({
        inputSchema: z.object({
          name: z.string(),
          input: z.record(z.string(), z.unknown()).optional(),
        }),
        execute: async () => "saved",
      }),
    };
    const result = await runTurnLoop(
      loopInput(model, goBack, { tools: deferredTool }),
    );
    expect(result).toEqual({ text: "", finishReason: "error" });
  });

  it("keeps the reply when only a read ran and the wrap-up failed too", async () => {
    const result = await runTurnLoop(
      loopInput(
        failingAfterTool(),
        { ...goBack, changeTools: new Set() },
        { tools: workTool },
      ),
    );
    expect(result.text).toBe("The note still needs saving.");
  });

  it("keeps the finished answer when the extra round fails", async () => {
    const { model } = scriptedModel([
      "Here is your summary.",
      new Error("provider down"),
    ]);
    const result = await runTurnLoop(loopInput(model, goBack));
    expect(result.text).toBe("Here is your summary.");
  });

  it("asks nothing after a first plan Core refused", async () => {
    let asked = 0;
    let calls = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => {
        calls += 1;
        return streamOf(
          calls === 1
            ? {
                content: [
                  {
                    type: "tool-call",
                    toolCallId: "plan_1",
                    toolName: "update_plan",
                    input: "{}",
                  },
                ],
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                warnings: [],
                usage,
              }
            : {
                content: [{ type: "text", text: "Answer." }],
                finishReason: { unified: "stop", raw: "stop" },
                warnings: [],
                usage,
              },
        );
      },
    });
    await runTurnLoop(
      loopInput(
        model,
        {
          inherited: false,
          doneCheck: async () => {
            asked += 1;
            return null;
          },
          openSteps: async () => null,
        },
        {
          tools: {
            update_plan: tool({
              inputSchema: z.object({}),
              execute: async (): Promise<string> => {
                throw new Error("The plan must keep every step it has now");
              },
            }),
          },
        },
      ),
    );
    expect(asked).toBe(0);
  });

  it("writes a new answer when the extra round worked and ran out of steps", async () => {
    let calls = 0;
    const model = new MockLanguageModelV3({
      doStream: async (options) => {
        calls += 1;
        // The wrap-up, without tools, says what the work came to.
        if (options.toolChoice?.type === "none")
          return streamOf({
            content: [{ type: "text", text: "The posts are scheduled." }],
            finishReason: { unified: "stop", raw: "stop" },
            warnings: [],
            usage,
          });
        return streamOf(
          calls === 1
            ? {
                content: [
                  { type: "text", text: "The posts still need scheduling." },
                ],
                finishReason: { unified: "stop", raw: "stop" },
                warnings: [],
                usage,
              }
            : {
                content: [
                  {
                    type: "tool-call",
                    toolCallId: `call_${calls}`,
                    toolName: "work",
                    input: "{}",
                  },
                ],
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                warnings: [],
                usage,
              },
        );
      },
    });
    const result = await runTurnLoop(
      loopInput(
        model,
        { doneCheck: async () => "Go back.", openSteps: async () => null },
        { maxSteps: 3 },
      ),
    );
    // The first answer is stale once the extra round scheduled the posts.
    expect(result.text).toBe("The posts are scheduled.");
    expect(calls).toBe(4);
  });

  it("keeps the finished answer when the extra round did nothing and wrote nothing", async () => {
    const { model, calls } = scriptedModel(["Here is your summary.", ""]);
    const result = await runTurnLoop(loopInput(model, goBack));
    expect(result.text).toBe("Here is your summary.");
    expect(calls()).toBe(2);
  });

  it("lets the answer through when Core does or cannot answer", async () => {
    for (const doneCheck of [
      async () => null,
      async () => {
        throw new Error("Core is down");
      },
    ]) {
      const { model } = answeringModel();
      const result = await runTurnLoop(
        loopInput(model, { doneCheck, openSteps: async () => null }),
      );
      expect(result.text).toBe("Answer 1.");
      expect(model.doStreamCalls).toHaveLength(1);
    }
  });

  it("never asks with one step left, in a part, or in a background run", async () => {
    let asked = 0;
    const plan = {
      doneCheck: async () => {
        asked += 1;
        return "Go back.";
      },
      openSteps: async () => null,
    };
    await runTurnLoop(loopInput(answeringModel().model, plan, { maxSteps: 2 }));
    await runTurnLoop(loopInput(answeringModel().model, plan, { part: true }));
    await runTurnLoop(
      loopInput(answeringModel().model, plan, {
        background: true,
        message: "Brief.",
      }),
    );
    expect(asked).toBe(0);
  });

  it("names the plan's open steps in the keep-going nudge", async () => {
    const { model, seen } = answeringModel();
    await runTurnLoop(
      loopInput(
        model,
        {
          doneCheck: async () => null,
          openSteps: async () => "- s2 [pending] Rows",
        },
        { background: true, message: "Brief." },
      ),
    );
    expect(seen[1]).toBe(`${KEEP_GOING_PROMPT}\n\n- s2 [pending] Rows`);
  });

  it("names the plan's open steps in the time-up report", async () => {
    const clock = { now: 0 };
    const { model, calls } = tirelessModel(clock);
    await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "Fill the table.",
      tools,
      maxSteps: 500,
      background: true,
      deadline: 60 * MINUTE,
      stopped: new AbortController().signal,
      now: () => clock.now,
      plan: {
        inherited: true,
        doneCheck: async () => null,
        openSteps: async () =>
          "Open steps in your plan (revision 2):\n- s2 [pending] Rows 13 to 30",
        changeTools: new Set(),
      },
    });
    const report = calls.at(-1);
    expect(report?.toolChoice).toEqual({ type: "none" });
    expect(report?.lastUser).toBe(
      `${TIME_UP_PROMPT}\n\nOpen steps in your plan (revision 2):\n- s2 [pending] Rows 13 to 30`,
    );
  });

  it("checks completion without a plan when checkWithoutPlan is set, at most once, without asking openSteps", async () => {
    const { model, seen } = answeringModel();
    let doneCalls = 0;
    let openCalls = 0;
    const result = await runTurnLoop(
      loopInput(model, {
        inherited: false,
        checkWithoutPlan: true,
        doneCheck: async () => {
          doneCalls += 1;
          return "Before you finish: complete the remaining work.";
        },
        openSteps: async () => {
          openCalls += 1;
          return "- s1";
        },
      }),
    );
    expect(doneCalls).toBe(1);
    expect(openCalls).toBe(0);
    expect(seen).toEqual([
      "Do the three things.",
      "Before you finish: complete the remaining work.",
    ]);
    expect(result.text).toBe("Answer 2.");
  });

  it("reminds the model its previous draft was not shown when a bounced foreground turn hits wrap-up", async () => {
    const seenWrapUps: string[] = [];
    let calls = 0;
    const model = new MockLanguageModelV3({
      doStream: async (options) => {
        calls += 1;
        if (options.toolChoice?.type === "none") {
          const lastUser = options.prompt.at(-1);
          const content =
            lastUser?.role === "user" && Array.isArray(lastUser.content)
              ? lastUser.content
                  .filter((part) => part.type === "text")
                  .map((part) => part.text)
                  .join("")
              : "";
          seenWrapUps.push(content);
          return streamOf({
            content: [{ type: "text", text: "Complete outline in full." }],
            finishReason: { unified: "stop", raw: "stop" },
            warnings: [],
            usage,
          });
        }
        return streamOf(
          calls === 1
            ? {
                content: [{ type: "text", text: "Round-1 full outline." }],
                finishReason: { unified: "stop", raw: "stop" },
                warnings: [],
                usage,
              }
            : {
                content: [
                  {
                    type: "tool-call",
                    toolCallId: `call_${calls}`,
                    toolName: "work",
                    input: "{}",
                  },
                ],
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                warnings: [],
                usage,
              },
        );
      },
    });
    const result = await runTurnLoop(
      loopInput(
        model,
        {
          inherited: false,
          checkWithoutPlan: true,
          doneCheck: async () => "Before you finish: verify one detail.",
          openSteps: async () => null,
        },
        { maxSteps: 3 },
      ),
    );
    expect(result.text).toBe("Complete outline in full.");
    expect(seenWrapUps).toEqual([FOREGROUND_BOUNCED_TIME_UP_PROMPT]);
    expect(seenWrapUps[0]).toContain(
      "Your previous draft was NOT shown to the user and will be discarded.",
    );
  });
});

describe("runTurnLoop typedToolErrors fresh recovery note", () => {
  it("delivers one fresh user-side recovery note after a TypedToolError and stops injecting once a step succeeds", async () => {
    let step = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => {
        step += 1;
        if (step === 1) {
          return streamOf({
            content: [
              {
                type: "tool-call",
                toolCallId: "call_conflict",
                toolName: "create_table",
                input: '{"slug":"investors"}',
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            warnings: [],
            usage,
          });
        }
        if (step === 2) {
          return streamOf({
            content: [
              {
                type: "tool-call",
                toolCallId: "call_list",
                toolName: "list_tables",
                input: "{}",
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            warnings: [],
            usage,
          });
        }
        return streamOf({
          content: [{ type: "text", text: "Created the table cleanly." }],
          finishReason: { unified: "stop", raw: "stop" },
          warnings: [],
          usage,
        });
      },
    });

    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "Create an investor table.",
      tools: {
        create_table: tool({
          inputSchema: z.object({ slug: z.string() }),
          execute: async (): Promise<unknown> => {
            throw new TypedToolError(
              classifyCoreToolError({
                status: 409,
                message: "Table identifier already exists",
              }),
            );
          },
        }),
        list_tables: tool({
          inputSchema: z.object({}),
          execute: async () => ({ tables: [] }),
        }),
      },
      maxSteps: 10,
      background: false,
      typedToolErrors: true,
      deadline: 60 * MINUTE,
      stopped: new AbortController().signal,
      now: () => 0,
    });

    expect(result.text).toBe("Created the table cleanly.");
    expect(model.doStreamCalls).toHaveLength(3);

    // Step 2 sees tool error immediately followed by a fresh user-side recovery note.
    const step2Prompt = model.doStreamCalls[1]?.prompt ?? [];
    expect(step2Prompt.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "user",
    ]);
    const recoveryMsg = step2Prompt.at(-1);
    const recoveryText =
      recoveryMsg && Array.isArray(recoveryMsg.content)
        ? recoveryMsg.content.map((p) => ("text" in p ? p.text : "")).join("")
        : "";
    expect(recoveryText).toContain(
      "Tool error recovery note (from Core, not the owner):",
    );
    expect(recoveryText).toContain('"kind":"conflict"');
    expect(recoveryText).toContain('"retryable":true');

    // Step 3 (after list_tables succeeded) does NOT inject another recovery note.
    const step3Prompt = model.doStreamCalls[2]?.prompt ?? [];
    expect(step3Prompt.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "user",
      "assistant",
      "tool",
    ]);
  });

  it("injects no recovery note when typedToolErrors is off", async () => {
    let step = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => {
        step += 1;
        if (step === 1) {
          return streamOf({
            content: [
              {
                type: "tool-call",
                toolCallId: "call_1",
                toolName: "create_table",
                input: "{}",
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            warnings: [],
            usage,
          });
        }
        return streamOf({
          content: [{ type: "text", text: "Failed." }],
          finishReason: { unified: "stop", raw: "stop" },
          warnings: [],
          usage,
        });
      },
    });

    await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "Create a table.",
      tools: {
        create_table: tool({
          inputSchema: z.object({}),
          execute: async (): Promise<unknown> => {
            throw new TypedToolError(
              classifyCoreToolError({
                status: 409,
                message: "Table identifier already exists",
              }),
            );
          },
        }),
      },
      maxSteps: 10,
      background: false,
      deadline: 60 * MINUTE,
      stopped: new AbortController().signal,
      now: () => 0,
    });

    const step2Prompt = model.doStreamCalls[1]?.prompt ?? [];
    expect(step2Prompt.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
    ]);
  });

  it("unwraps deferred call_tool capability names in recovery notes for schema, forbidden, and inner errors", async () => {
    let step = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => {
        step += 1;
        if (step === 1) {
          return streamOf({
            content: [
              {
                type: "tool-call",
                toolCallId: "deferred_schema",
                toolName: "call_tool",
                input: JSON.stringify({
                  name: "create_newsletter_issue",
                  input: { badField: 1 },
                }),
              },
              {
                type: "tool-call",
                toolCallId: "deferred_forbidden",
                toolName: "call_tool",
                input: JSON.stringify({
                  name: "send_email_draft",
                  input: { draftId: "d1" },
                }),
              },
              {
                type: "tool-call",
                toolCallId: "deferred_conflict",
                toolName: "call_tool",
                input: JSON.stringify({
                  name: "list_tables",
                  input: {},
                }),
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            warnings: [],
            usage,
          });
        }
        return streamOf({
          content: [{ type: "text", text: "Handled deferred errors." }],
          finishReason: { unified: "stop", raw: "stop" },
          warnings: [],
          usage,
        });
      },
    });

    const { tools: deferredTools } = buildTurnToolSet({
      capabilities: [
        "list_tasks",
        "list_tables",
        "send_email_draft",
        "create_newsletter_issue",
      ],
      deferredTools: {
        core: ["list_tasks"],
        deferred: [
          "list_tables",
          "send_email_draft",
          "create_newsletter_issue",
        ],
        granted: ["list_tasks", "list_tables", "create_newsletter_issue"],
      },
      typedToolErrors: true,
      executeCapability: async () => {
        throw new TypedToolError(
          classifyCoreToolError({
            status: 409,
            message: "Table state changed",
          }),
        );
      },
    });

    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "Run deferred tools.",
      tools: deferredTools,
      maxSteps: 10,
      background: false,
      typedToolErrors: true,
      deadline: 60 * MINUTE,
      stopped: new AbortController().signal,
      now: () => 0,
    });

    expect(result.text).toBe("Handled deferred errors.");
    const step2Prompt = model.doStreamCalls[1]?.prompt ?? [];
    const recoveryMsg = step2Prompt.at(-1);
    const recoveryText =
      recoveryMsg && Array.isArray(recoveryMsg.content)
        ? recoveryMsg.content.map((p) => ("text" in p ? p.text : "")).join("")
        : "";
    expect(recoveryText).toContain(
      "Tool error recovery note (from Core, not the owner):",
    );
    expect(recoveryText).toContain(
      '- create_newsletter_issue: {"kind":"invalid_input","retryable":true,',
    );
    expect(recoveryText).toContain(
      '- send_email_draft: {"kind":"forbidden","retryable":false,',
    );
    expect(recoveryText).toContain(
      '- list_tables: {"kind":"conflict","retryable":true,',
    );
    expect(recoveryText).not.toContain("- call_tool:");
  });
});

describe("the stall detector (E8)", () => {
  function stuckPollTools() {
    let waitForCalls = 0;
    let pollCalls = 0;
    let sleepCalls = 0;
    const set = {
      get_task_status: tool({
        inputSchema: z.object({ taskId: z.string() }),
        execute: async ({ taskId }) => {
          pollCalls += 1;
          return {
            taskId,
            status: "RUNNING",
            checkedAt: `2026-11-27T01:0${pollCalls}:00Z`,
          };
        },
      }),
      bash: tool({
        inputSchema: z.object({ command: z.string() }),
        execute: async () => {
          sleepCalls += 1;
          return { exitCode: 0, stdout: "" };
        },
      }),
      wait_for: tool({
        inputSchema: z.object({ kind: z.string(), id: z.string() }),
        execute: async ({ id }) => {
          waitForCalls += 1;
          return { watchId: `watch-${id}`, status: "WAITING" };
        },
      }),
    };
    return {
      tools: set,
      counts: () => ({ pollCalls, sleepCalls, waitForCalls }),
    };
  }

  function pollingModel(options: { recoverAfterNudge: boolean }) {
    const prompts: { toolChoice: unknown; lastUser: string }[] = [];
    let callNum = 0;
    const model = new MockLanguageModelV3({
      doStream: async (callOptions) => {
        callNum += 1;
        const last = callOptions.prompt.findLast((m) => m.role === "user");
        const lastUser =
          last && Array.isArray(last.content)
            ? last.content.map((p) => ("text" in p ? p.text : "")).join("")
            : "";
        prompts.push({ toolChoice: callOptions.toolChoice, lastUser });
        if (callOptions.toolChoice?.type === "none") {
          return streamOf({
            content: [
              {
                type: "text",
                text: "DONE: Blocked waiting for task-1; existing follow-up remains active.",
              },
            ],
            finishReason: { unified: "stop", raw: "stop" },
            warnings: [],
            usage,
          });
        }
        if (
          options.recoverAfterNudge &&
          lastUser.includes("Stop repeating that loop")
        ) {
          if (
            callOptions.prompt.some(
              (m) =>
                m.role === "tool" &&
                Array.isArray(m.content) &&
                m.content.some(
                  (part) =>
                    part.type === "tool-result" && part.toolName === "wait_for",
                ),
            )
          ) {
            return streamOf({
              content: [
                {
                  type: "text",
                  text: "DONE: Registered wait_for on task-1 and ended without polling.",
                },
              ],
              finishReason: { unified: "stop", raw: "stop" },
              warnings: [],
              usage,
            });
          }
          return streamOf({
            content: [
              {
                type: "tool-call",
                toolCallId: `wait_${callNum}`,
                toolName: "wait_for",
                input: JSON.stringify({ kind: "background_run", id: "task-1" }),
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            warnings: [],
            usage,
          });
        }
        // Alternates get_task_status and bash sleep 120 on a stuck Task.
        const isSleepStep = callNum % 2 === 0;
        return streamOf({
          content: [
            {
              type: "tool-call",
              toolCallId: `poll_${callNum}`,
              toolName: isSleepStep ? "bash" : "get_task_status",
              input: JSON.stringify(
                isSleepStep ? { command: "sleep 120" } : { taskId: "task-1" },
              ),
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          warnings: [],
          usage,
        });
      },
    });
    return { model, prompts };
  }

  it("nudges on Strike 1 so a stuck-Coworker polling run switches to wait_for instead of timing out", async () => {
    const { tools: pollTools, counts } = stuckPollTools();
    const { model, prompts } = pollingModel({ recoverAfterNudge: true });
    const events: TurnStallEvent[] = [];

    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "Watch task-1.",
      tools: pollTools,
      maxSteps: 60,
      background: true,
      deadline: 20 * MINUTE,
      stopped: new AbortController().signal,
      now: () => 0,
      stallDetector: true,
      onStall: (event) => {
        events.push(event);
      },
    });

    expect(events).toEqual([
      {
        pattern: "poll_no_progress",
        tools: ["get_task_status"],
        count: 3,
        strike: 1,
        action: "nudged",
      },
    ]);
    expect(counts().pollCalls).toBe(3);
    expect(counts().waitForCalls).toBe(1);
    expect(prompts.some((p) => p.lastUser.includes("wait_for"))).toBe(true);
    expect(result.text).toBe(
      "Registered wait_for on task-1 and ended without polling.",
    );
  });

  it("ends a background run cleanly with a blocked report on Strike 2 without deleting watches", async () => {
    const { tools: pollTools, counts } = stuckPollTools();
    const { model, prompts } = pollingModel({ recoverAfterNudge: false });
    const events: TurnStallEvent[] = [];

    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "Watch task-1.",
      tools: pollTools,
      maxSteps: 60,
      background: true,
      deadline: 20 * MINUTE,
      stopped: new AbortController().signal,
      now: () => 0,
      stallDetector: true,
      onStall: (event) => {
        events.push(event);
      },
    });

    expect(events).toEqual([
      {
        pattern: "poll_no_progress",
        tools: ["get_task_status"],
        count: 3,
        strike: 1,
        action: "nudged",
      },
      {
        pattern: "poll_no_progress",
        tools: ["get_task_status"],
        count: 3,
        strike: 2,
        action: "stopped",
      },
    ]);
    // Stopped after 6 unchanged polls (instead of spinning 60 steps / 20 min).
    expect(counts().pollCalls).toBe(6);
    const finalCall = prompts.at(-1);
    expect(finalCall?.toolChoice).toEqual({ type: "none" });
    expect(finalCall?.lastUser).toContain(
      "watch or follow-up remains in place",
    );
    expect(result.text).toBe(
      "Blocked waiting for task-1; existing follow-up remains active.",
    );
  });

  it("leaves flag-off versions unchanged when polling repeats", async () => {
    const { tools: pollTools, counts } = stuckPollTools();
    const { model } = pollingModel({ recoverAfterNudge: false });

    await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "Watch task-1.",
      tools: pollTools,
      maxSteps: 10,
      background: true,
      deadline: 20 * MINUTE,
      stopped: new AbortController().signal,
      now: () => 0,
    });

    // Without stallDetector, all 10 steps run before wrap-up (5 polls + 5 sleeps).
    expect(counts().pollCalls).toBe(5);
    expect(counts().sleepCalls).toBe(5);
  });

  it("catches foreground repeat_same and skips doneCheck bounce after Strike 2 stop", async () => {
    let calls = 0;
    let doneCheckCalls = 0;
    const events: TurnStallEvent[] = [];
    const readTools = {
      list_tasks: tool({
        inputSchema: z.object({ state: z.string() }),
        execute: async () => ({ tasks: [{ id: "t1", status: "RUNNING" }] }),
      }),
    };
    const model = new MockLanguageModelV3({
      doStream: async (callOptions) => {
        calls += 1;
        if (callOptions.toolChoice?.type === "none") {
          return streamOf({
            content: [
              { type: "text", text: "Blocked: task list never changed." },
            ],
            finishReason: { unified: "stop", raw: "stop" },
            warnings: [],
            usage,
          });
        }
        return streamOf({
          content: [
            {
              type: "tool-call",
              toolCallId: `list_${calls}`,
              toolName: "list_tasks",
              input: JSON.stringify({ state: "open" }),
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          warnings: [],
          usage,
        });
      },
    });

    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "Check tasks.",
      tools: readTools,
      maxSteps: 40,
      background: false,
      deadline: 10 * MINUTE,
      stopped: new AbortController().signal,
      now: () => 0,
      stallDetector: true,
      onStall: (event) => {
        events.push(event);
      },
      plan: {
        inherited: true,
        doneCheck: async () => {
          doneCheckCalls += 1;
          return "Go back.";
        },
        openSteps: async () => "- s1 [pending] Wait for t1",
        changeTools: new Set(),
      },
    });

    expect(events.map((e) => [e.pattern, e.strike, e.action])).toEqual([
      ["repeat_same", 1, "nudged"],
      ["repeat_same", 2, "stopped"],
    ]);
    expect(doneCheckCalls).toBe(0);
    expect(result.text).toBe("Blocked: task list never changed.");
  });

  it("includes wait_for and update_plan guidance when deferred capabilities are offered via call_tool", async () => {
    const prompts: string[] = [];
    const events: TurnStallEvent[] = [];
    let polls = 0;

    const deferredOnlyTools = {
      call_tool: tool({
        inputSchema: z.object({
          name: z.string(),
          input: z.record(z.string(), z.unknown()).optional(),
        }),
        execute: async ({ name }) => {
          polls += 1;
          return {
            tool: name,
            status: "RUNNING",
            checkedAt: `2026-11-30T10:0${polls}:00Z`,
          };
        },
      }),
    };

    const model = new MockLanguageModelV3({
      doStream: async (callOptions) => {
        const lastUser = callOptions.prompt.findLast((m) => m.role === "user");
        const lastText =
          lastUser && Array.isArray(lastUser.content)
            ? lastUser.content
                .map((part) => ("text" in part ? part.text : ""))
                .join("")
            : "";
        prompts.push(lastText);
        if (lastText.includes("Stop repeating that loop")) {
          return streamOf({
            content: [{ type: "text", text: "Waiting on image via watch." }],
            finishReason: { unified: "stop", raw: "stop" },
            warnings: [],
            usage,
          });
        }
        return streamOf({
          content: [
            {
              type: "tool-call",
              toolCallId: `deferred_${prompts.length}`,
              toolName: "call_tool",
              input: JSON.stringify({
                name: "get_image",
                input: { jobId: "img-42" },
              }),
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          warnings: [],
          usage,
        });
      },
    });

    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "Check the image render.",
      tools: deferredOnlyTools,
      offeredCapabilities: ["get_image", "wait_for", "update_plan"],
      maxSteps: 20,
      background: false,
      deadline: 10 * MINUTE,
      stopped: new AbortController().signal,
      now: () => 0,
      stallDetector: true,
      onStall: (event) => {
        events.push(event);
      },
    });

    expect(events).toEqual([
      {
        pattern: "poll_no_progress",
        tools: ["get_image"],
        count: 3,
        strike: 1,
        action: "nudged",
      },
    ]);
    const nudge = prompts.find((text) =>
      text.includes("Stop repeating that loop"),
    );
    expect(nudge).toContain("`wait_for`");
    expect(nudge).toContain("`update_plan`");
    expect(result.text).toBe("Waiting on image via watch.");
  });

  it("appends UNSENT_DRAFT_REPLY_REMINDER to stallBlockedPrompt when a bounced foreground turn stalls", async () => {
    let calls = 0;
    let wrapUpPromptText = "";
    const events: TurnStallEvent[] = [];
    const readTools = {
      list_tasks: tool({
        inputSchema: z.object({ state: z.string() }),
        execute: async () => ({ tasks: [{ id: "t1", status: "RUNNING" }] }),
      }),
    };
    const model = new MockLanguageModelV3({
      doStream: async (callOptions) => {
        calls += 1;
        if (callOptions.toolChoice?.type === "none") {
          const lastUser = callOptions.prompt.findLast(
            (m) => m.role === "user",
          );
          wrapUpPromptText =
            lastUser && Array.isArray(lastUser.content)
              ? lastUser.content
                  .map((part) => ("text" in part ? part.text : ""))
                  .join("")
              : "";
          return streamOf({
            content: [
              {
                type: "text",
                text: "Full final deliverable after stall wrap-up.",
              },
            ],
            finishReason: { unified: "stop", raw: "stop" },
            warnings: [],
            usage,
          });
        }
        if (calls === 1) {
          return streamOf({
            content: [{ type: "text", text: "Round-1 draft deliverable." }],
            finishReason: { unified: "stop", raw: "stop" },
            warnings: [],
            usage,
          });
        }
        return streamOf({
          content: [
            {
              type: "tool-call",
              toolCallId: `list_${calls}`,
              toolName: "list_tasks",
              input: JSON.stringify({ state: "open" }),
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          warnings: [],
          usage,
        });
      },
    });

    const result = await runTurnLoop({
      model,
      system: "You are a bot.",
      message: "Check tasks and summarize.",
      tools: readTools,
      maxSteps: 40,
      background: false,
      deadline: 10 * MINUTE,
      stopped: new AbortController().signal,
      now: () => 0,
      stallDetector: true,
      onStall: (event) => {
        events.push(event);
      },
      plan: {
        inherited: true,
        doneCheck: async () => "Double-check tasks before replying.",
        openSteps: async () => null,
        changeTools: new Set(),
      },
    });

    expect(events.map((e) => [e.pattern, e.strike, e.action])).toEqual([
      ["repeat_same", 1, "nudged"],
      ["repeat_same", 2, "stopped"],
    ]);
    expect(wrapUpPromptText).toContain(UNSENT_DRAFT_REPLY_REMINDER);
    expect(wrapUpPromptText).toContain(
      "You repeated a no-progress loop after being warned; you cannot call tools any more.",
    );
    expect(result.text).toBe("Full final deliverable after stall wrap-up.");
  });
});
