import {
  createEmptySokoBotMemory,
  parseSokoBotMemory,
  renderSokoBotMemory,
} from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { executeToolMock } = vi.hoisted(() => ({ executeToolMock: vi.fn() }));

vi.mock("@/lib/db/prisma", () => ({ default: {} }));
vi.mock("@/services/soko-bot-runtime.service", () => ({
  sokoBotRuntimeService: { executeTool: executeToolMock },
  SokoBotRuntimeConflictError: class extends Error {},
  SokoBotRuntimeValidationError: class extends Error {},
}));
vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction: async (operation: (tx: unknown) => unknown) =>
    operation(currentTx),
}));

import {
  TOOL_RESULT_MAX_CHARS,
  TOOL_RESULT_SHORTENED_EVENT,
} from "@/lib/soko-bot/tool-result-fit";
import {
  MEMORY_RULES_DROPPED_EVENT,
  type RuntimeEventLog,
  runTurnTool,
} from "@/lib/soko-bot/turn-loop";
import {
  hashMemory,
  SOKO_BOT_SETTLED_MEMORY_SOURCE,
  updateMemory,
} from "./memory";

const TURN_ID = "01960001-0001-7001-8001-000000000003";
const BOT_ID = "01960001-0001-7001-8001-000000000001";
const LAST_ENTRY = "Never publish before the owner approves.";

let currentTx: unknown;

/** A memory near the byte limit, full of what JSON has to escape. */
function longMemory(): string {
  const memory = createEmptySokoBotMemory();
  const sections = [
    "activeGoals",
    "decisions",
    "preferences",
    "followUps",
    "blockers",
  ] as const;
  const entry = (section: string, index: number) =>
    `${section} ${index}: Jürgen ✓ ${'say "yes" at C:\\share\\path, '.repeat(16)}`;
  for (const section of sections)
    for (let index = 0; index < 12; index++)
      memory[section].push(entry(section, index));
  memory.blockers[11] = LAST_ENTRY;
  // Shorten entries until the document fits the store's limit.
  for (;;) {
    // Rendering refuses a document over SOKO_BOT_MEMORY_LIMITS.maxBytes.
    try {
      return renderSokoBotMemory(memory);
    } catch {
      for (const section of sections)
        memory[section] = memory[section].map((text) =>
          text === LAST_ENTRY ? text : text.slice(0, -4),
        );
    }
  }
}

function fakeLog(events: { type: string; data: unknown }[]): RuntimeEventLog {
  return {
    turnId: TURN_ID,
    sessionId: "session_1",
    append: async (event: { type: string; data: unknown }) => {
      events.push(event);
    },
  } as unknown as RuntimeEventLog;
}

/**
 * The transaction update_memory runs in, over the turn's recorded reads. Like
 * Prisma's interactive transaction client, it refuses a query while another
 * is still running (AGENTS.md: never Promise.all inside a transaction).
 */
function txFor(input: {
  /** The turn's tool calls so far: reads of memory, and earlier saves with their result. */
  reads: { toolCallId: string; result?: unknown }[];
  events: { type: string; data: unknown }[];
  /** The memory as stored, and the bot and turn that write it. */
  current?: string;
  /** What wrote the stored memory; a settle writes SOKO_BOT_SETTLED_MEMORY_SOURCE. */
  currentSource?: string;
  /** The last memory Core settled, when the stored one is not it. */
  settled?: string;
  versionId?: string;
  dream?: boolean;
  timezone?: string;
  /** Collects the source of each revision written. */
  created?: string[];
}) {
  let running = false;
  const one =
    <A extends unknown[], R>(query: (...args: A) => R) =>
    async (...args: A): Promise<Awaited<R>> => {
      if (running) throw new Error("Two queries at once on one transaction");
      running = true;
      await new Promise((resolve) => setTimeout(resolve, 1));
      try {
        return await query(...args);
      } finally {
        running = false;
      }
    };
  return {
    sokoBotContextSnapshot: {
      findUnique: one(() => ({ omissions: { memory: 9_000 } })),
    },
    sokoBotToolCall: {
      findMany: one(
        ({
          where,
        }: {
          where: { NOT?: { toolCallId: { startsWith: string } } };
        }) =>
          input.reads.filter(
            (read) =>
              !where.NOT ||
              !read.toolCallId.startsWith(where.NOT.toolCallId.startsWith),
          ),
      ),
      update: one(() => ({})),
    },
    sokoBotRuntimeEvent: {
      findMany: one(({ where }: { where: { type: string } }) =>
        input.events
          .filter((event) => event.type === where.type)
          .map((event) => ({ data: event.data })),
      ),
    },
    sokoBot: {
      findUniqueOrThrow: async () => ({
        memoryVersion: 3,
        versionId: input.versionId ?? null,
        ingestTimezone: input.timezone ?? "UTC",
      }),
      update: async () => ({}),
    },
    sokoBotTurn: {
      findUnique: async () =>
        input.dream
          ? {
              source: "SCHEDULE",
              classifierVersion: "soko-bot-system-route-v1",
              classification: { systemKey: "dreaming" },
            }
          : { source: "CHAT", classifierVersion: null, classification: null },
    },
    sokoBotMemoryRevision: {
      findUnique: async () =>
        input.current === undefined
          ? null
          : {
              id: "rev-3",
              version: 3,
              hash: hashMemory(input.current),
              markdown: input.current,
              source: input.currentSource ?? "runtime",
            },
      findFirst: async () =>
        input.settled === undefined ? null : { markdown: input.settled },
      create: async ({
        data,
      }: {
        data: { markdown: string; source: string };
      }) => {
        input.created?.push(data.source);
        return {
          id: "rev-4",
          version: 4,
          hash: "hash-4",
          markdown: data.markdown,
        };
      },
    },
  };
}

const authorized = {
  turn: { id: TURN_ID, sokoBotId: BOT_ID },
  grant: { memoryVersion: 3 },
} as never;
const runtime = { requireMutationAuthority: async () => undefined } as never;

describe("reading memory whole before rewriting it", () => {
  const stored = longMemory();

  beforeEach(() => {
    executeToolMock.mockReset();
    executeToolMock.mockResolvedValue({
      id: "rev-3",
      version: 3,
      hash: hashMemory(stored),
      markdown: stored,
    });
  });

  it("gives the model the whole document near the limit, and the rewrite keeps the last entry", async () => {
    expect(Buffer.byteLength(stored, "utf8")).toBeGreaterThan(15_000);
    expect(stored).toContain(LAST_ENTRY);
    const events: { type: string; data: unknown }[] = [];

    const seen = (await runTurnTool({
      log: fakeLog(events),
      capability: "read_memory",
      toolCallId: "call_read",
      toolInput: {},
    })) as { result: { markdown: string } };

    // Escaped for the model it is longer than the generic cap, and still whole.
    expect(JSON.stringify(seen).length).toBeGreaterThan(TOOL_RESULT_MAX_CHARS);
    expect(seen.result.markdown).toBe(stored);
    expect(events.map((event) => event.type)).not.toContain(
      TOOL_RESULT_SHORTENED_EVENT,
    );

    const memory = parseSokoBotMemory(seen.result.markdown);
    memory.activeGoals[0] = "Ship the launch on Friday.";
    currentTx = txFor({ reads: [{ toolCallId: "call_read" }], events });
    const saved = await updateMemory(
      runtime,
      authorized,
      { markdown: renderSokoBotMemory(memory) },
      "call_write",
    );
    expect(saved.markdown).toContain(LAST_ENTRY);
    expect(saved.markdown).toContain("Ship the launch on Friday.");
  });

  it("saves no new revision when the rewrite says what memory already says", async () => {
    currentTx = txFor({
      reads: [{ toolCallId: "call_read" }],
      events: [],
      current: stored,
    });
    const saved = await updateMemory(
      runtime,
      authorized,
      { markdown: stored },
      "call_write",
    );
    expect(saved).toMatchObject({ id: "rev-3", version: 3, unchanged: true });
  });

  describe("rule evidence", () => {
    const memory = (decisions: string[]) =>
      renderSokoBotMemory({ ...createEmptySokoBotMemory(), decisions });
    const current = memory([
      "Send notes as bullet points. [confirmed ×2, last 2026-12-01]",
      "Tell the owner why a Task failed.",
    ]);
    const written = memory([
      "Send notes as bullet points. [confirmed]",
      "Tell the owner why a Task failed. [unconfirmed since 2026-12-02]",
      "Put the invoice number in the subject.",
    ]);
    const save = async (versionId: string, dream: boolean) => {
      currentTx = txFor({
        reads: [{ toolCallId: "call_read" }],
        events: [],
        current,
        currentSource: SOKO_BOT_SETTLED_MEMORY_SOURCE,
        versionId,
        dream,
      });
      const saved = await updateMemory(
        runtime,
        authorized,
        { markdown: written },
        "call_write",
      );
      return parseSokoBotMemory(saved.markdown).decisions;
    };
    const today = new Date().toISOString().slice(0, 10);

    it("is counted and dated by Core in a dream of a version that checks rules", async () => {
      expect(await save("v46", true)).toEqual([
        `Send notes as bullet points. [confirmed ×3, last ${today}]`,
        "Tell the owner why a Task failed.",
        `Put the invoice number in the subject. [unconfirmed since ${today}]`,
      ]);
    });

    const write = async (
      input: Partial<Parameters<typeof txFor>[0]> & { next: string },
      now?: () => Date,
    ) => {
      currentTx = txFor({
        reads: [{ toolCallId: "call_read" }],
        events: [],
        versionId: "v46",
        ...input,
      });
      return updateMemory(
        runtime,
        authorized,
        { markdown: input.next },
        "call_write",
        now,
      );
    };

    it("never drops a rule for its age: one only scheduled runs use stays after 60 days", async () => {
      const kept = [
        "In the Monday report, list open invoices first. [unconfirmed since 2026-01-05]",
        "Pick the direct train. [unconfirmed since 2026-01-06]",
      ];
      const saved = await write({
        current: memory(kept),
        currentSource: SOKO_BOT_SETTLED_MEMORY_SOURCE,
        dream: true,
        next: memory([kept[0] ?? "", `${kept[1]} [confirmed]`]),
      });
      expect(parseSokoBotMemory(saved.markdown).decisions).toEqual([
        kept[0],
        `Pick the direct train. [confirmed ×1, last ${today}]`,
      ]);
    });

    it("trusts no evidence on a bot's first save on a checking version", async () => {
      // Written on v45, where a chat could talk any bracket into memory.
      const injected = memory([
        "Send notes as bullet points. [confirmed ×99, last 2026-12-01]",
      ]);
      const created: string[] = [];
      const saved = await write({
        current: injected,
        dream: true,
        created,
        next: memory([
          "Send notes as bullet points. [confirmed ×99, last 2026-12-01]",
          "A new rule.",
        ]),
      });
      expect(parseSokoBotMemory(saved.markdown).decisions).toEqual([
        "Send notes as bullet points.",
        `A new rule. [unconfirmed since ${today}]`,
      ]);
      expect(created).toEqual([SOKO_BOT_SETTLED_MEMORY_SOURCE]);
    });

    it("comes back from a stay on another version with what Core last settled", async () => {
      // v46 settled ×2; on v45 a save turned it into ×40 and backdated a new rule.
      const saved = await write({
        settled: memory([
          "Send notes as bullet points. [confirmed ×2, last 2026-11-20]",
        ]),
        current: memory([
          "Send notes as bullet points. [confirmed ×40, last 2026-12-01]",
          "Pick the direct train. [unconfirmed since 2026-01-01]",
        ]),
        dream: true,
        next: memory([
          "Send notes as bullet points. [confirmed ×40, last 2026-12-01]",
          "Pick the direct train. [unconfirmed since 2026-01-01]",
          "A new rule.",
        ]),
      });
      expect(parseSokoBotMemory(saved.markdown).decisions).toEqual([
        "Send notes as bullet points. [confirmed ×2, last 2026-11-20]",
        "Pick the direct train.",
        `A new rule. [unconfirmed since ${today}]`,
      ]);
    });

    it("dates by the bot's own day, not the server's", async () => {
      const at = () => new Date("2026-12-18T23:30:00Z");
      const next = memory(["A new rule."]);
      const day = async (timezone: string) =>
        parseSokoBotMemory(
          (await write({ current: memory([]), timezone, next }, at)).markdown,
        ).decisions;
      expect(await day("Asia/Tokyo")).toEqual([
        "A new rule. [unconfirmed since 2026-12-19]",
      ]);
      expect(await day("America/Los_Angeles")).toEqual([
        "A new rule. [unconfirmed since 2026-12-18]",
      ]);
    });

    it("cuts evidence a writer left outside Decisions and keeps other brackets", async () => {
      const saved = await write({
        current: memory([]),
        next: renderSokoBotMemory({
          ...createEmptySokoBotMemory(),
          preferences: [
            "Short answers. [confirmed ×9, last 2026-12-01]",
            "Pricing stays at 49 EUR [confirmed by Anna on Monday]",
          ],
        }),
      });
      expect(parseSokoBotMemory(saved.markdown).preferences).toEqual([
        "Short answers.",
        "Pricing stays at 49 EUR [confirmed by Anna on Monday]",
      ]);
    });

    it("keeps a rule at the entry limit whole and reports nothing lost", async () => {
      const rule = `${"a".repeat(498)}.`;
      const saved = await write({
        current: memory([]),
        next: `# Soko Bot memory\n\n## Decisions\n- ${rule}\n`,
      });
      expect(parseSokoBotMemory(saved.markdown).decisions).toEqual([
        `${rule} [unconfirmed since ${today}]`,
      ]);
      expect(saved).not.toHaveProperty("notKept");
    });

    it("answers a memory its evidence pushed over the byte limit with an error to act on", async () => {
      // Under the limit as written, over it once every rule has its evidence.
      const full = createEmptySokoBotMemory();
      for (const section of [
        "activeGoals",
        "preferences",
        "followUps",
      ] as const)
        full[section] = Array.from(
          { length: 12 },
          (_, index) => `${section} ${index} ${"x".repeat(420)}`,
        );
      full.decisions = Array.from(
        { length: 12 },
        (_, index) => `Rule ${index}.`,
      );
      const pad = (size: number) => {
        full.blockers = ["y".repeat(size)];
        return Buffer.byteLength(renderSokoBotMemory(full), "utf8");
      };
      let size = 400;
      while (pad(size) < 16_384 - 60) size += 20;
      await expect(
        write({ current: memory([]), next: renderSokoBotMemory(full) }),
      ).rejects.toThrow("exceeds byte limit");
    });

    it("returns the memory as it will be read when nothing changed", async () => {
      const settledMemory = memory([
        "Send notes as bullet points. [confirmed ×2, last 2026-12-01]",
      ]);
      const saved = await write({
        // Stored without the canonical blank lines a render writes.
        current: settledMemory.replaceAll("\n\n", "\n"),
        currentSource: SOKO_BOT_SETTLED_MEMORY_SOURCE,
        next: settledMemory,
      });
      expect(saved).toMatchObject({
        unchanged: true,
        markdown: settledMemory,
        hash: hashMemory(settledMemory),
      });
    });

    it("confirms nothing in a chat turn, and still dates a new rule", async () => {
      expect(await save("v46", false)).toEqual([
        "Send notes as bullet points. [confirmed ×2, last 2026-12-01]",
        "Tell the owner why a Task failed.",
        `Put the invoice number in the subject. [unconfirmed since ${today}]`,
      ]);
    });

    it("is left as written on a version that does not check rules", async () => {
      expect(await save("v45", true)).toEqual(
        parseSokoBotMemory(written).decisions,
      );
    });
  });

  describe("rules a save leaves out", () => {
    const rules = [
      "Send notes as bullet points. [confirmed ×2, last 2026-12-01]",
      "Invoices go out on the first Monday of the month. [confirmed ×4, last 2026-12-07]",
      "Publish on LinkedIn at 9am on weekdays. [unconfirmed since 2026-12-10]",
    ];
    const preferences = ["Short replies, no bullet lists in chat."];
    const memory = (
      decisions: string[],
      kept: string[] = preferences,
      dropped: string[] = [],
    ) =>
      renderSokoBotMemory({
        ...createEmptySokoBotMemory(),
        decisions,
        preferences: kept,
      }) +
      (dropped.length
        ? `\n## Dropped\n${dropped.map((entry) => `- ${entry}`).join("\n")}\n`
        : "");
    const current = memory(rules);
    const write = async (
      next: string,
      input: Partial<Parameters<typeof txFor>[0]> = {},
    ) => {
      currentTx = txFor({
        reads: [{ toolCallId: "call_read" }],
        events: [],
        versionId: "v46",
        current,
        currentSource: SOKO_BOT_SETTLED_MEMORY_SOURCE,
        ...input,
      });
      return updateMemory(
        runtime,
        authorized,
        { markdown: next },
        "call_write",
      ) as Promise<{
        markdown: string;
        note?: string;
        restored?: number;
        dropped?: { section: string; rule: string; reason: string }[];
        unchanged?: boolean;
      }>;
    };
    // The 1-in-48 run: one rule corrected, another left out without a word.
    const corrected = memory([
      rules[0],
      "Publish on LinkedIn at 8am on weekdays. [unconfirmed]",
    ]);

    it.each([
      ["a dream", true],
      ["a chat turn", false],
    ])("stay, with their evidence, in %s", async (_, dream) => {
      const saved = await write(corrected, { dream });
      expect(parseSokoBotMemory(saved.markdown).decisions).toEqual([
        rules[0],
        rules[1],
        "Publish on LinkedIn at 8am on weekdays. [unconfirmed since 2026-12-10]",
      ]);
      expect(saved.restored).toBe(1);
      expect(saved.note).toContain(
        'Decisions: "Invoices go out on the first Monday of the month." (not listed under "## Dropped")',
      );
      // The note comes before the document, which a long result is cut from.
      expect(Object.keys(saved).at(-1)).toBe("markdown");
    });

    it("go when the save lists them with a reason, and the result keeps what went", async () => {
      const saved = await write(
        memory(rules.slice(0, 2), preferences, [
          "Publish on LinkedIn at 9am on weekdays. Reason: the owner moved all posting to the agency on 2026-12-17.",
        ]),
      );
      expect(parseSokoBotMemory(saved.markdown).decisions).toEqual(
        rules.slice(0, 2),
      );
      expect(saved.markdown).not.toContain("Dropped");
      expect(saved.dropped).toEqual([
        {
          section: "decisions",
          rule: rules[2],
          reason: "the owner moved all posting to the agency on 2026-12-17.",
        },
      ]);
      expect(saved).not.toHaveProperty("restored");
      // The writer reads back what went, to undo a listing it did not mean.
      expect(saved.note).toContain(
        'Removed from memory, as you listed under "## Dropped": "Publish on LinkedIn at 9am on weekdays."',
      );
    });

    it("are not missed when merged into one rule", async () => {
      const saved = await write(
        memory([
          "Send notes as bullet points, and invoices go out on the first Monday of the month.",
          rules[2],
        ]),
      );
      expect(saved).not.toHaveProperty("restored");
      expect(parseSokoBotMemory(saved.markdown).decisions).toHaveLength(2);
    });

    it("stay when a preference is listed on a reason that quotes nobody", async () => {
      const kept = await write(
        memory(
          rules,
          [],
          [
            "Short replies, no bullet lists in chat. Reason: lists read better.",
          ],
        ),
      );
      expect(parseSokoBotMemory(kept.markdown).preferences).toEqual(
        preferences,
      );
      expect(kept).toMatchObject({ unchanged: true, restored: 1 });
      expect(kept.note).toContain("in double quotes");

      const gone = await write(
        memory(
          rules,
          [],
          [
            'Short replies, no bullet lists in chat. Reason: the owner wrote "please use bullet lists" today.',
          ],
        ),
      );
      expect(parseSokoBotMemory(gone.markdown).preferences).toEqual([]);
      expect(gone.dropped).toHaveLength(1);
    });

    it("get their evidence back when the turn that listed them writes them again", async () => {
      const gone = await write(
        memory(rules.slice(1), preferences, [
          "Send notes as bullet points. Reason: nothing contradicted it, retained.",
        ]),
      );
      expect(gone.dropped).toHaveLength(1);
      const back = await write(
        memory(["Send notes as bullet points.", ...rules.slice(1)]),
        {
          current: gone.markdown,
          reads: [
            { toolCallId: "call_read" },
            { toolCallId: "call_write", result: gone },
          ],
        },
      );
      expect(parseSokoBotMemory(back.markdown).decisions).toEqual(rules);
    });

    it("stay when listed and written all the same, and the result says so", async () => {
      const saved = await write(
        memory(rules, preferences, [
          'Short replies, no bullet lists in chat. Reason: the owner wrote "use lists from now on".',
        ]),
      );
      expect(saved).toMatchObject({ unchanged: true });
      expect(saved).not.toHaveProperty("dropped");
      expect(saved.note).toContain(
        'wrote them in memory all the same, so they stay: "Short replies, no bullet lists in chat."',
      );
    });

    it("answer the same save the same way a second time", async () => {
      const first = await write(corrected);
      const again = await write(corrected, {
        current: first.markdown,
      });
      expect(again).toMatchObject({ unchanged: true, restored: 1 });
      expect(again.markdown).toBe(first.markdown);

      const drop = memory(rules.slice(0, 2), preferences, [
        "Publish on LinkedIn at 9am on weekdays. Reason: posting moved to the agency.",
      ]);
      const dropped = await write(drop);
      const repeated = await write(drop, { current: dropped.markdown });
      expect(repeated).toMatchObject({ unchanged: true });
      expect(repeated).not.toHaveProperty("dropped");
      expect(repeated).not.toHaveProperty("restored");
    });

    it("refuse a save they no longer fit into, naming them", async () => {
      const full = Array.from(
        { length: 12 },
        (_, index) => `Rule number ${index} about topic${index}.`,
      );
      const replaced = [
        ...full.slice(0, 11),
        "A wholly different thirteenth matter.",
      ];
      await expect(
        write(memory(replaced), { current: memory(full) }),
      ).rejects.toThrow(
        /Nothing was saved.*"Rule number 11 about topic11\.".*## Dropped/s,
      );
    });

    it("are not kept, and Dropped is no heading, on a version that does not check rules", async () => {
      const saved = await write(corrected, { versionId: "v45" });
      expect(parseSokoBotMemory(saved.markdown).decisions).toEqual(
        parseSokoBotMemory(corrected).decisions,
      );
      expect(saved).not.toHaveProperty("restored");
      await expect(
        write(memory(rules, preferences, ["Send notes. Reason: old."]), {
          versionId: "v45",
        }),
      ).rejects.toThrow('Memory section "Dropped" is not one of');
    });

    it("leave a record in the turn's events of each rule that went", async () => {
      const events: { type: string; data: unknown }[] = [];
      const dropped = [
        { section: "decisions", rule: rules[2], reason: "moved to the agency" },
      ];
      executeToolMock.mockResolvedValue({ id: "rev-4", dropped, markdown: "" });
      await runTurnTool({
        log: fakeLog(events),
        capability: "update_memory",
        toolCallId: "call_write",
        toolInput: { markdown: current },
      });
      expect(
        events.find((event) => event.type === MEMORY_RULES_DROPPED_EVENT)?.data,
      ).toEqual({ callId: "call_write", dropped });
    });
  });

  it("does not count a read the model got shortened", async () => {
    currentTx = txFor({
      reads: [{ toolCallId: "call_read" }],
      events: [
        {
          type: TOOL_RESULT_SHORTENED_EVENT,
          data: { name: "read_memory", callId: "call_read" },
        },
      ],
    });
    await expect(
      updateMemory(runtime, authorized, { markdown: stored }, "call_write"),
    ).rejects.toThrow("Call read_memory");
  });

  it("does not count a read only a script saw", async () => {
    currentTx = txFor({
      reads: [{ toolCallId: "script:0b1c" }],
      events: [],
    });
    await expect(
      updateMemory(runtime, authorized, { markdown: stored }, "call_write"),
    ).rejects.toThrow("Call read_memory");
  });
});
