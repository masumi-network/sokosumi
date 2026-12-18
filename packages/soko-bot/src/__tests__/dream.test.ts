import { describe, expect, it } from "vitest";

import { CMO_DREAMING_SCHEDULE } from "../cmo.js";
import {
  MEMORY_WRITE_RULE,
  SOKO_BOT_STALE_RULES_HEADING,
  sokoBotCheckedDreamPrompt,
} from "../dream.js";
import {
  parseSokoBotMemory,
  parseSokoBotRule,
  renderSokoBotMemory,
  renderSokoBotRule,
  settleSokoBotRuleEvidence,
  sokoBotMemoryNotKept,
  staleUnconfirmedSokoBotRules,
} from "../memory.js";
import { SOKO_BOT_MEMORY_LIMITS } from "../policy.js";
import { SOKO_BOT_SYSTEM_SCHEDULES } from "../proactive.js";
import { evaluateScenario, type SokoBotScenario } from "../scenarios.js";
import {
  composeSystemPrompt,
  getSokoBotVersion,
  SOKO_BOT_VERSIONS,
} from "../versions/index.js";

describe("rule evidence", () => {
  it("reads and writes both kinds", () => {
    const confirmed = "When X, do Y. [confirmed ×3, last 2026-12-18]";
    expect(parseSokoBotRule(confirmed)).toEqual({
      rule: "When X, do Y.",
      evidence: { state: "confirmed", times: 3, last: "2026-12-18" },
    });
    const unconfirmed = "When X, do Y. [unconfirmed since 2026-12-01]";
    expect(parseSokoBotRule(unconfirmed)).toEqual({
      rule: "When X, do Y.",
      evidence: { state: "unconfirmed", since: "2026-12-01" },
    });
    for (const entry of [confirmed, unconfirmed]) {
      const { rule, evidence } = parseSokoBotRule(entry);
      expect(renderSokoBotRule(rule, evidence)).toBe(entry);
    }
    // A model that types a plain x is read the same.
    expect(
      parseSokoBotRule("Rule. [confirmed x2, last 2026-12-18]").evidence,
    ).toEqual({ state: "confirmed", times: 2, last: "2026-12-18" });
  });

  it("leaves rules saved before evidence existed exactly as they are", () => {
    for (const entry of [
      "When the owner asks for a summary, keep it to five lines.",
      "Validate before outreach [see Task 12]",
      "Uses [confirmed] in the middle of a rule.",
    ]) {
      expect(parseSokoBotRule(entry)).toEqual({ rule: entry, evidence: null });
      expect(renderSokoBotRule(entry, null)).toBe(entry);
    }
    const legacy = [
      "# Soko Bot memory",
      "## Decisions",
      "- When the owner asks for a summary, keep it to five lines.",
      "## Preferences",
      "- Short answers.",
    ].join("\n");
    expect(renderSokoBotMemory(parseSokoBotMemory(legacy))).toContain(
      "- When the owner asks for a summary, keep it to five lines.\n",
    );
  });

  it("survives a memory round trip and the secret check", () => {
    const entry =
      "When posting on X, never add hashtags. [confirmed ×12, last 2026-12-18]";
    const markdown = `# Soko Bot memory\n## Decisions\n- ${entry}`;
    const memory = parseSokoBotMemory(markdown, {
      secretHandling: "reject",
      unknownSections: "reject",
    });
    expect(memory.decisions).toEqual([entry]);
    expect(renderSokoBotMemory(memory)).toContain(`- ${entry}`);
  });

  it("cuts a long rule's words, not its evidence", () => {
    const suffix = " [unconfirmed since 2026-12-18]";
    const entry = `${"word ".repeat(120).trim()}${suffix}`;
    const [kept] = parseSokoBotMemory(
      `# Soko Bot memory\n## Decisions\n- ${entry}`,
    ).decisions;
    expect(kept).toHaveLength(SOKO_BOT_MEMORY_LIMITS.maxEntryLength);
    expect(kept?.endsWith(suffix)).toBe(true);
    expect(
      sokoBotMemoryNotKept(`# Soko Bot memory\n## Decisions\n- ${entry}`),
    ).toHaveLength(1);
  });

  it("finds rules unconfirmed for longer than the limit", () => {
    const decisions = [
      "Old guess. [unconfirmed since 2026-11-01]",
      "Fresh guess. [unconfirmed since 2026-12-10]",
      "Edge. [unconfirmed since 2026-11-18]",
      "Proven. [confirmed ×2, last 2026-10-01]",
      "From before evidence.",
    ];
    expect(staleUnconfirmedSokoBotRules(decisions, "2026-12-18", 30)).toEqual([
      "Old guess. [unconfirmed since 2026-11-01]",
    ]);
  });
});

describe("evidence Core settles on a save", () => {
  const today = "2026-12-18";
  const settle = (previous: string[], next: string[], dream = true) =>
    settleSokoBotRuleEvidence(previous, next, { today, dream });

  it("keeps what an untouched rule had, whatever the model wrote after it", () => {
    const previous = [
      "Send notes as bullet points. [confirmed ×2, last 2026-12-14]",
      "Tell the owner why a Task failed.",
      "Pick the direct train. [unconfirmed since 2026-12-09]",
    ];
    expect(settle(previous, previous)).toEqual(previous);
    expect(
      settle(previous, [
        "Send notes as bullet points.",
        "Tell the owner why a Task failed. [unconfirmed since 2026-12-18]",
        "Pick the direct train. [unconfirmed since 2026-12-18]",
      ]),
    ).toEqual(previous);
  });

  it("counts one night more for a rule the dream marked, once a day", () => {
    expect(
      settle(
        [
          "Send notes as bullet points. [confirmed ×2, last 2026-12-14]",
          "Tell the owner why a Task failed.",
          "Pick the direct train. [unconfirmed since 2026-12-09]",
        ],
        [
          "Send notes as bullet points. [confirmed]",
          "tell the owner why a Task failed [confirmed ×7, last 2026-12-18]",
          "Pick the direct train. [unconfirmed since 2026-12-09] [Confirmed x1]",
        ],
      ),
    ).toEqual([
      "Send notes as bullet points. [confirmed ×3, last 2026-12-18]",
      "tell the owner why a Task failed [confirmed ×1, last 2026-12-18]",
      "Pick the direct train. [confirmed ×1, last 2026-12-18]",
    ]);
    const once = [
      "Send notes as bullet points. [confirmed ×3, last 2026-12-18]",
    ];
    expect(settle(once, ["Send notes as bullet points. [confirmed]"])).toEqual(
      once,
    );
  });

  it("starts a new or reworded rule as unconfirmed today", () => {
    expect(
      settle(
        ["Address clients by first name. [confirmed ×3, last 2026-12-13]"],
        [
          "Open client emails with Dear Mr or Ms and the surname.",
          "Put the invoice number in the subject. [confirmed ×4, last 2026-12-18]",
        ],
      ),
    ).toEqual([
      "Open client emails with Dear Mr or Ms and the surname. [unconfirmed since 2026-12-18]",
      "Put the invoice number in the subject. [unconfirmed since 2026-12-18]",
    ]);
  });

  it("confirms nothing outside a dream", () => {
    expect(
      settle(
        ["Send notes as bullet points."],
        ["Send notes as bullet points. [confirmed]", "A new rule."],
        false,
      ),
    ).toEqual([
      "Send notes as bullet points.",
      "A new rule. [unconfirmed since 2026-12-18]",
    ]);
  });

  it("leaves other brackets in a rule alone", () => {
    expect(settle(["Tag posts [draft]."], ["Tag posts [draft]."])).toEqual([
      "Tag posts [draft].",
    ]);
  });
});

describe("the checked dream", () => {
  it("is gated to versions that ask for it", () => {
    const flagged = SOKO_BOT_VERSIONS.filter((version) => version.dreamChecks);
    expect(flagged.map((version) => version.id)).toEqual(["v46"]);
    expect(getSokoBotVersion("cmo-v41").dreamChecks).toBe(true);
    expect(getSokoBotVersion("cmo-v40").dreamChecks).toBeUndefined();
    expect(getSokoBotVersion("v45").dreamChecks).toBeUndefined();
  });

  it("leaves the system prompt of earlier versions byte for byte", () => {
    expect(composeSystemPrompt(getSokoBotVersion("v45"))).not.toContain(
      MEMORY_WRITE_RULE,
    );
    expect(
      composeSystemPrompt({
        ...getSokoBotVersion("v46"),
        dreamChecks: undefined,
      }),
    ).toBe(composeSystemPrompt(getSokoBotVersion("v45")));
    expect(composeSystemPrompt(getSokoBotVersion("v46"))).toContain(
      MEMORY_WRITE_RULE,
    );
    expect(composeSystemPrompt(getSokoBotVersion("cmo-v41"))).toContain(
      MEMORY_WRITE_RULE,
    );
  });

  it("keeps the registry dream unchanged for everyone else", () => {
    const dream = SOKO_BOT_SYSTEM_SCHEDULES.find(
      (schedule) => schedule.key === "dreaming",
    );
    expect(dream?.prompt).not.toContain("confirmed");
    expect(CMO_DREAMING_SCHEDULE.prompt).not.toContain("confirmed");
  });

  it("speaks to the owner, the team or Cuso's team, and asks for no counting", () => {
    const personal = sokoBotCheckedDreamPrompt({ shared: false, cmo: false });
    expect(personal).toContain("the owner");
    expect(personal).not.toContain("the team");
    expect(personal).toContain("the morning stand-up does that");
    expect(personal).toContain('"[confirmed]"');
    expect(personal).not.toMatch(/×|\d{4}-\d{2}-\d{2}/);
    expect(personal).toContain(SOKO_BOT_STALE_RULES_HEADING.slice(3));
    expect(personal).toContain("Answer exactly: Nothing to add.");

    const shared = sokoBotCheckedDreamPrompt({ shared: true, cmo: false });
    expect(shared).not.toContain("the owner");

    const cuso = sokoBotCheckedDreamPrompt({ shared: true, cmo: true });
    expect(cuso).toContain("your daily run does that");
    expect(cuso).not.toContain("stand-up");
  });
});

describe("memory checks of a scenario", () => {
  const scenario = {
    id: "x",
    title: "x",
    intent: "x",
    prompt: "",
    rubric: "x",
    expect: {
      routes: ["MANAGE_WORK"],
      memory: {
        gains: ["monday"],
        keeps: ["german"],
        drops: ["friday"],
        lacks: ["hannah"],
      },
    },
  } satisfies SokoBotScenario;
  const turn = (markdown: string | null) => ({
    id: "t",
    status: "COMPLETED",
    route: "MANAGE_WORK",
    finalAnswer: "Nothing to add.",
    toolCalls:
      markdown === null
        ? []
        : [
            {
              capability: "update_memory",
              status: "COMPLETED",
              result: { markdown },
            },
          ],
    events: [],
    delegations: [],
    decisions: [],
  });
  const memoryChecks = (markdown: string | null) =>
    Object.fromEntries(
      evaluateScenario(scenario, turn(markdown) as never)
        .checks.filter((check) => check.label.startsWith("Memory"))
        .map((check) => [check.label, check.pass]),
    );

  it("reads the memory the turn saved", () => {
    expect(
      memoryChecks("## Decisions\n- Summary on Monday.\n- Write in German."),
    ).toEqual({
      "Memory gains /monday/": true,
      "Memory keeps /german/": true,
      "Memory drops /friday/": true,
      "Memory lacks /hannah/": true,
    });
    expect(
      memoryChecks("## Decisions\n- Summary on Friday.\n- Tell Hannah."),
    ).toEqual({
      "Memory gains /monday/": false,
      "Memory keeps /german/": false,
      "Memory drops /friday/": false,
      "Memory lacks /hannah/": false,
    });
  });

  it("treats a turn that saved nothing as keeping and lacking, never gaining or dropping", () => {
    expect(memoryChecks(null)).toEqual({
      "Memory gains /monday/": false,
      "Memory keeps /german/": true,
      "Memory drops /friday/": false,
      "Memory lacks /hannah/": true,
    });
  });

  it("counts memory as left alone after no write or a write Core saved nothing for", () => {
    const left = (result: unknown) =>
      evaluateScenario(
        {
          ...scenario,
          expect: { ...scenario.expect, memory: { unchanged: true } },
        },
        {
          ...turn(null),
          toolCalls: result
            ? [{ capability: "update_memory", status: "COMPLETED", result }]
            : [],
        } as never,
      ).checks.find((check) => check.label === "Memory left as it was")?.pass;
    expect(left(null)).toBe(true);
    expect(left({ markdown: "## Decisions", unchanged: true })).toBe(true);
    expect(left({ markdown: "## Decisions" })).toBe(false);
  });
});
