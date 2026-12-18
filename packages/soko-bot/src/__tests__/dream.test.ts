import { describe, expect, it } from "vitest";

import { CMO_DREAMING_SCHEDULE } from "../cmo.js";
import {
  MEMORY_WRITE_RULE,
  SOKO_BOT_RULES_TO_CHECK_HEADING,
  SOKO_BOT_UNSEEN_RULES_HEADING,
  sokoBotCheckedDreamPrompt,
} from "../dream.js";
import {
  keepUnnamedSokoBotRules,
  parseSokoBotMemory,
  parseSokoBotRule,
  renderSokoBotMemory,
  renderSokoBotRule,
  settleSokoBotRuleEvidence,
  sokoBotMemoryDrops,
  sokoBotMemoryNotKept,
  sokoBotRulesToCheck,
  sokoBotRuleTexts,
  trustedSokoBotRules,
  unseenSokoBotRules,
  withoutSokoBotRuleEvidence,
} from "../memory.js";
import { SOKO_BOT_MEMORY_LIMITS } from "../policy.js";
import {
  SOKO_BOT_GOAL_OWNERS,
  SOKO_BOT_GOAL_OWNERS_SHARED,
  SOKO_BOT_SYSTEM_SCHEDULES,
} from "../proactive.js";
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
    const max = SOKO_BOT_MEMORY_LIMITS.maxEntryLength;
    const entry = `${"word ".repeat(120).trim()}${suffix}`;
    const [kept] = parseSokoBotMemory(
      `# Soko Bot memory\n## Decisions\n- ${entry}`,
    ).decisions;
    expect(kept).toHaveLength(max + suffix.length);
    expect(kept?.endsWith(suffix)).toBe(true);
    expect(
      sokoBotMemoryNotKept(`# Soko Bot memory\n## Decisions\n- ${entry}`),
    ).toHaveLength(1);
  });

  it("never cuts a rule within the entry limit for the evidence added to it", () => {
    const rule = `${"a".repeat(498)}.`;
    const markdown = `# Soko Bot memory\n## Decisions\n- ${rule} [confirmed]`;
    expect(sokoBotMemoryNotKept(markdown, { ruleMarks: true })).toEqual([]);
    const { decisions } = parseSokoBotMemory(markdown, { ruleMarks: true });
    const settled = settleSokoBotRuleEvidence(
      [`${rule} [confirmed ×9998, last 2026-12-01]`],
      decisions,
      { today: "2026-12-18", dream: true },
    );
    expect(settled).toEqual([`${rule} [confirmed ×9999, last 2026-12-18]`]);
    // Stored and read back, the rule and its evidence are whole.
    const stored = renderSokoBotMemory({
      ...parseSokoBotMemory(markdown, { ruleMarks: true }),
      decisions: settled,
    });
    expect(parseSokoBotMemory(stored).decisions).toEqual(settled);
  });

  it("takes only a count of at least one and a real date as evidence", () => {
    for (const entry of [
      "Rule. [confirmed ×0, last 2026-12-18]",
      "Rule. [confirmed ×2, last 2026-13-45]",
      "Rule. [unconfirmed since 2026-02-30]",
      "Rule. [confirmed by Anna on Monday]",
    ])
      expect(parseSokoBotRule(entry)).toEqual({ rule: entry, evidence: null });
  });

  it("hands readers the rules without their evidence", () => {
    expect(
      sokoBotRuleTexts([
        "Flag mail from the bank. [confirmed ×4, last 2026-12-18]",
        "Archive newsletters. [unconfirmed since 2026-12-01]",
        "Pricing stays at 49 EUR [confirmed by Anna on Monday]",
      ]),
    ).toEqual([
      "Flag mail from the bank.",
      "Archive newsletters.",
      "Pricing stays at 49 EUR [confirmed by Anna on Monday]",
    ]);
  });

  it("cuts evidence from entries outside Decisions, and nothing else", () => {
    expect(
      withoutSokoBotRuleEvidence(
        "Short answers. [confirmed ×99, last 2026-12-18]",
      ),
    ).toBe("Short answers.");
    for (const entry of [
      "Pricing stays at 49 EUR [confirmed by Anna on Monday]",
      "The offer is [confirmed]",
    ])
      expect(withoutSokoBotRuleEvidence(entry)).toBe(entry);
  });
});

describe("rules the dream is pointed at", () => {
  const decisions = [
    "Old guess. [unconfirmed since 2026-11-01]",
    "Fresh guess. [unconfirmed since 2026-12-10]",
    "Proven. [confirmed ×2, last 2026-10-01]",
    "From before evidence.",
  ];
  const nights = (from: string, count: number) =>
    Array.from({ length: count }, (_, index) =>
      new Date(Date.parse(`${from}T03:00:00Z`) + index * 86_400_000)
        .toISOString()
        .slice(0, 10),
    );

  it("lists an unconfirmed rule only after enough reviews ran over it", () => {
    expect(unseenSokoBotRules(decisions, nights("2026-11-02", 30), 30)).toEqual(
      ["Old guess. [unconfirmed since 2026-11-01]"],
    );
    expect(unseenSokoBotRules(decisions, nights("2026-11-02", 29), 30)).toEqual(
      [],
    );
  });

  it("ages nothing over an idle gap or a stay on another version", () => {
    // Sixty days on the calendar, five weeks of them without a review.
    const reviews = [...nights("2026-11-02", 10), ...nights("2026-12-17", 15)];
    expect(unseenSokoBotRules(decisions, reviews, 30)).toEqual([]);
    expect(unseenSokoBotRules(decisions, [], 30)).toEqual([]);
  });

  it("points at saved rules whose words turn up in what was said", () => {
    const saved = [
      "When the owner asks for meeting notes, send them as bullet points. [confirmed ×2, last 2026-12-01]",
      "When booking a train, pick the direct connection. [unconfirmed since 2026-12-05]",
      "Short answers.",
    ];
    expect(
      sokoBotRulesToCheck(saved, [
        "Please send me the meeting notes from today.",
        "Here are the notes as bullet points: …",
      ]),
    ).toEqual([saved[0]]);
    expect(sokoBotRulesToCheck(saved, ["Good morning."])).toEqual([]);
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

  it("keeps a rule's evidence through a rewording", () => {
    const previous = [
      "When the owner asks for meeting notes, send them as bullet points. [confirmed ×4, last 2026-12-10]",
      "When booking a train for the owner, pick the direct connection. [unconfirmed since 2026-11-20]",
      "Reply to “urgent” mail the same day – always. [confirmed ×2, last 2026-12-01]",
    ];
    expect(
      settle(previous, [
        "When the owner asks for meeting notes, then send them as bullet points!",
        "When booking a train for the owner: pick the direct connection",
        'Reply to "urgent" mail the same day - always.',
      ]),
    ).toEqual([
      "When the owner asks for meeting notes, then send them as bullet points! [confirmed ×4, last 2026-12-10]",
      "When booking a train for the owner: pick the direct connection [unconfirmed since 2026-11-20]",
      'Reply to "urgent" mail the same day - always. [confirmed ×2, last 2026-12-01]',
    ]);
  });

  it("follows the evidence a writer copied onto a rule it rewrote further", () => {
    const previous = [
      "When sharing meeting notes, send them as bullet points. [confirmed ×2, last 2026-12-10]",
      "When drafting an email to a client, address them by first name. [confirmed ×3, last 2026-12-12]",
    ];
    expect(
      settle(previous, [
        "When sharing meeting notes, send bullet points and put the decisions first. [confirmed ×2, last 2026-12-10]",
        // Another rule about the same situation is no continuation of it.
        "When drafting an email to a client, open with Dear Mr or Ms and the surname. [confirmed ×3, last 2026-12-12]",
      ]),
    ).toEqual([
      "When sharing meeting notes, send bullet points and put the decisions first. [confirmed ×2, last 2026-12-10]",
      "When drafting an email to a client, open with Dear Mr or Ms and the surname. [unconfirmed since 2026-12-18]",
    ]);
  });

  it("takes the evidence of a dropped twin when its writer copied it onto the rule it kept", () => {
    expect(
      settle(
        [
          "When sharing meeting notes, send them as bullet points. [confirmed ×3, last 2026-12-12]",
          "Share meeting notes as a list of bullet points. [unconfirmed since 2026-12-06]",
        ],
        [
          "Share meeting notes as a list of bullet points. [confirmed ×3, last 2026-12-12]",
        ],
      ),
    ).toEqual([
      "Share meeting notes as a list of bullet points. [confirmed ×3, last 2026-12-12]",
    ]);
  });

  it("gives a merged rule the stronger evidence, and each earlier rule to one rule only", () => {
    expect(
      settle(
        [
          "When the owner asks for meeting notes, send bullet points. [unconfirmed since 2026-12-01]",
          "When the owner asks for meeting notes, send them as bullet points. [confirmed ×3, last 2026-12-10]",
        ],
        ["When the owner asks for meeting notes, send them as bullet points."],
      ),
    ).toEqual([
      "When the owner asks for meeting notes, send them as bullet points. [confirmed ×3, last 2026-12-10]",
    ]);
    // One earlier rule cannot vouch for two.
    expect(
      settle(
        [
          "Send the owner meeting notes as bullet points. [confirmed ×3, last 2026-12-10]",
        ],
        [
          "Send the owner the meeting notes as bullet points.",
          "Send the owner meeting notes as short bullet points.",
        ],
      ).filter((entry) => entry.includes("confirmed ×3")),
    ).toHaveLength(1);
  });

  it("keeps the stronger evidence of a rule saved twice", () => {
    expect(
      settle(
        [
          "Send notes as bullet points. [unconfirmed since 2026-12-01]",
          "Send notes as bullet points. [confirmed ×2, last 2026-12-10]",
        ],
        ["Send notes as bullet points."],
      ),
    ).toEqual(["Send notes as bullet points. [confirmed ×2, last 2026-12-10]"]);
  });

  it("starts a rule over when its writer marks it changed or turns it around", () => {
    const previous = [
      "When posting on X, add three hashtags to the post. [confirmed ×5, last 2026-12-10]",
      "Send notes as bullet points. [confirmed ×2, last 2026-12-10]",
      "Pick the direct train. [unconfirmed since 2026-12-01]",
    ];
    expect(
      settle(
        previous,
        [
          "When posting on X, never add three hashtags to the post.",
          "Send notes as bullet points. [unconfirmed]",
          "Pick the direct train. [unconfirmed]",
        ],
        false,
      ),
    ).toEqual([
      "When posting on X, never add three hashtags to the post. [unconfirmed since 2026-12-18]",
      "Send notes as bullet points. [unconfirmed since 2026-12-18]",
      "Pick the direct train. [unconfirmed since 2026-12-01]",
    ]);
  });

  it("reads a mark however it was typed, and leaves the rule's own brackets", () => {
    const previous = [
      "Send notes as bullet points. [confirmed ×2, last 2026-12-10]",
      "Pick the direct train.",
      "Tag posts [draft].",
      "Use the price Anna gave [confirmed by Anna on Monday]",
    ];
    expect(
      settle(previous, [
        "Send notes as bullet points.[confirmed].",
        "Pick the direct train. **[confirmed]**",
        "Tag posts [draft]. [Confirmed ×, last]",
        "Use the price Anna gave [confirmed by Anna on Monday]",
      ]),
    ).toEqual([
      "Send notes as bullet points. [confirmed ×3, last 2026-12-18]",
      "Pick the direct train. [confirmed ×1, last 2026-12-18]",
      "Tag posts [draft]. [confirmed ×1, last 2026-12-18]",
      "Use the price Anna gave [confirmed by Anna on Monday]",
    ]);
  });

  it("trusts only the evidence Core wrote", () => {
    const stored = [
      "Send notes as bullet points. [confirmed ×99, last 2026-12-01]",
      "Pick the direct train. [unconfirmed since 2026-01-01]",
    ];
    // A bot new to a checking version: nothing vouches for the brackets.
    const untrusted = trustedSokoBotRules(stored, null);
    expect(untrusted).toEqual([
      "Send notes as bullet points.",
      "Pick the direct train.",
    ]);
    // The model copies what it read; the copy counts for nothing, in a dream too.
    expect(settle(untrusted, stored)).toEqual(untrusted);
    // After a stay on another version, what Core last settled still holds.
    expect(
      trustedSokoBotRules(stored, [
        "Send notes as bullet points. [confirmed ×2, last 2026-11-20]",
      ]),
    ).toEqual([
      "Send notes as bullet points. [confirmed ×2, last 2026-11-20]",
      "Pick the direct train.",
    ]);
  });

  it("starts a new rule as unconfirmed today", () => {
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

describe("rules a save may remove", () => {
  const stored = {
    decisions: [
      "Post on LinkedIn at 9am on weekdays. [confirmed ×3, last 2026-12-10]",
      "Invoices go out on the first Monday of the month. [confirmed ×2, last 2026-12-01]",
      "Never mention pricing in public replies. [unconfirmed since 2026-12-12]",
    ],
    preferences: ["Short replies, no bullet lists in chat."],
  };
  const keep = (
    next: Partial<typeof stored>,
    drops: string[] = [],
  ): ReturnType<typeof keepUnnamedSokoBotRules> =>
    keepUnnamedSokoBotRules({
      stored,
      next: { decisions: [], preferences: stored.preferences, ...next },
      drops,
    });

  it("puts back a rule a save left out, where it stood and with its evidence", () => {
    const kept = keep({
      decisions: [
        "Post on LinkedIn at 8am on weekdays. [unconfirmed]",
        stored.decisions[2],
      ],
    });
    expect(kept.decisions).toEqual([
      "Post on LinkedIn at 8am on weekdays. [unconfirmed]",
      stored.decisions[1],
      stored.decisions[2],
    ]);
    expect(kept.restored).toEqual([
      {
        section: "decisions",
        rule: "Invoices go out on the first Monday of the month.",
        why: "unnamed",
      },
    ]);
    expect(kept.dropped).toEqual([]);
  });

  it("lets a rule go when the save lists it with a reason", () => {
    const kept = keep({ decisions: stored.decisions.slice(0, 2) }, [
      "Never mention pricing in public replies. [unconfirmed since 2026-12-12] Reason: the owner posted the price list publicly on 2026-12-17.",
    ]);
    expect(kept.decisions).toEqual(stored.decisions.slice(0, 2));
    expect(kept.restored).toEqual([]);
    expect(kept.dropped).toEqual([
      {
        section: "decisions",
        rule: stored.decisions[2],
        reason: "the owner posted the price list publicly on 2026-12-17.",
      },
    ]);
  });

  it("reads a listing in other words, and keeps a rule listed without a reason", () => {
    const reworded = keep({ decisions: stored.decisions.slice(0, 2) }, [
      "Never mention pricing in any public replies — reason: price list is public now",
    ]);
    expect(reworded.dropped).toHaveLength(1);
    const bare = keep({ decisions: stored.decisions.slice(0, 2) }, [
      "Never mention pricing in public replies.",
    ]);
    expect(bare.decisions).toEqual(stored.decisions);
    expect(bare.restored).toEqual([
      {
        section: "decisions",
        rule: "Never mention pricing in public replies.",
        why: "no_reason",
      },
    ]);
  });

  it("counts a reworded, extended or merged rule as kept", () => {
    const kept = keep({
      decisions: [
        "On weekdays, post on LinkedIn at 9am.",
        "Invoices go out on the first Monday of the month, and never mention pricing in public replies.",
      ],
    });
    expect(kept.restored).toEqual([]);
    expect(kept.decisions).toHaveLength(2);
  });

  it("does not take a rule turned around for the rule it was", () => {
    const kept = keep({
      decisions: [
        stored.decisions[0],
        stored.decisions[1],
        "Always mention pricing in public replies.",
      ],
    });
    expect(kept.restored.map(({ rule }) => rule)).toEqual([
      "Never mention pricing in public replies.",
    ]);
  });

  it("follows a rule moved to the other section", () => {
    const kept = keep({
      decisions: stored.decisions.slice(0, 2),
      preferences: [
        ...stored.preferences,
        "Never mention pricing in public replies.",
      ],
    });
    expect(kept.restored).toEqual([]);
    expect(kept.decisions).toEqual(stored.decisions.slice(0, 2));
  });

  it("drops a preference only on a reason that quotes someone", () => {
    const unquoted = keep({ decisions: stored.decisions, preferences: [] }, [
      "Short replies, no bullet lists in chat. Reason: the owner seems to like lists now.",
    ]);
    expect(unquoted.preferences).toEqual(stored.preferences);
    expect(unquoted.restored).toEqual([
      {
        section: "preferences",
        rule: "Short replies, no bullet lists in chat.",
        why: "no_quote",
      },
    ]);
    const quoted = keep({ decisions: stored.decisions, preferences: [] }, [
      'Short replies, no bullet lists in chat. Reason: the owner wrote "use bullet lists from now on" on 2026-12-17.',
    ]);
    expect(quoted.preferences).toEqual([]);
    expect(quoted.dropped).toHaveLength(1);
  });

  it("ignores a listing of a rule that is still there or was never saved", () => {
    const kept = keep({ decisions: stored.decisions }, [
      "Post on LinkedIn at 9am on weekdays. Reason: moved to 8am.",
      "Reply within one hour. Reason: never agreed.",
    ]);
    expect(kept.decisions).toEqual(stored.decisions);
    expect(kept.dropped).toEqual([]);
    expect(kept.restored).toEqual([]);
  });

  it("misses one of two rules that differ only in a number or a short word", () => {
    const twins = {
      decisions: [
        "Budget cap for search ads is 500 EUR a month.",
        "Budget cap for social ads is 900 EUR a month.",
        "Remind the owner of invoice 12 on Monday.",
        "Remind the owner of invoice 14 on Monday.",
      ],
      preferences: [],
    };
    const kept = keepUnnamedSokoBotRules({
      stored: twins,
      next: {
        decisions: [twins.decisions[0], twins.decisions[2]],
        preferences: [],
      },
      drops: [],
    });
    expect(kept.decisions).toEqual(twins.decisions);
    expect(kept.restored).toHaveLength(2);
  });

  it("takes one listing for one rule", () => {
    const twins = {
      decisions: [
        "Send the weekly report to the board on Friday.",
        "Send the weekly report to the board on Friday morning.",
      ],
      preferences: [],
    };
    const kept = keepUnnamedSokoBotRules({
      stored: twins,
      next: { decisions: [], preferences: [] },
      drops: [
        "Send the weekly report to the board on Friday afternoon. Reason: board asked to stop.",
      ],
    });
    expect(kept.dropped).toHaveLength(1);
    expect(kept.restored).toHaveLength(1);
  });

  it("reads the Dropped section apart from the memory, and refuses a secret in it", () => {
    const markdown = [
      "## Decisions",
      "- Post on LinkedIn at 9am on weekdays.",
      "",
      "## dropped",
      "- Never mention pricing. Reason: owner said so.",
      "- None",
    ].join("\n");
    expect(sokoBotMemoryDrops(markdown)).toEqual([
      "Never mention pricing. Reason: owner said so.",
    ]);
    expect(
      parseSokoBotMemory(markdown, { unknownSections: "reject", drops: true })
        .decisions,
    ).toEqual(["Post on LinkedIn at 9am on weekdays."]);
    expect(() =>
      parseSokoBotMemory(markdown, { unknownSections: "reject" }),
    ).toThrow(/Dropped|dropped/);
    expect(() =>
      sokoBotMemoryDrops(
        "## Dropped\n- Use key sk-live-1234567890abcdefghijklmnop. Reason: rotated.",
      ),
    ).toThrow();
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
    expect(personal).toContain(SOKO_BOT_UNSEEN_RULES_HEADING.slice(3));
    expect(personal).toContain(SOKO_BOT_RULES_TO_CHECK_HEADING.slice(3));
    expect(personal).toContain("Answer exactly: Nothing to add.");
    // Nothing goes for its age, and no line says otherwise.
    expect(personal).toContain("Never drop a rule because it did not come up");
    // A removal is named, or Core keeps the rule.
    expect(personal).toContain('"## Dropped"');
    expect(MEMORY_WRITE_RULE).toContain('"## Dropped"');
    expect(personal).not.toMatch(/drop every rule/i);
    expect(personal.endsWith(SOKO_BOT_GOAL_OWNERS)).toBe(true);

    const shared = sokoBotCheckedDreamPrompt({ shared: true, cmo: false });
    expect(shared.endsWith(SOKO_BOT_GOAL_OWNERS_SHARED)).toBe(true);
    expect(shared.replace(SOKO_BOT_GOAL_OWNERS_SHARED, "")).not.toContain(
      "the owner",
    );

    const cuso = sokoBotCheckedDreamPrompt({ shared: true, cmo: true });
    expect(cuso).toContain("your daily run does that");
    expect(cuso).not.toContain("stand-up");
    expect(cuso).not.toContain(SOKO_BOT_GOAL_OWNERS_SHARED);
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
