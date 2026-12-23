import type { CmoCalendarEntry } from "@sokosumi/soko-bot";
import {
  type CmoVoiceProfile,
  seedTokenSimilarity,
  seedTokens,
} from "@/services/cmo-month-slots";

export const X_SINGLE_POST_TARGET = 255;
export const X_SINGLE_POST_GUIDE = `X single post: at most ${X_SINGLE_POST_TARGET} weighted characters including tags. Leave room for a link. Keep the concrete fact and cut the setup first.`;

export type CmoPostFormatChannel =
  | "x"
  | "linkedin"
  | "instagram"
  | "facebook"
  | "tiktok"
  | "youtube";

export type CmoPostFormatApproach =
  | "educational"
  | "product-led"
  | "promotional"
  | "social-proof";

export type CmoPostFormatLength = "micro" | "short" | "medium" | "deep";

export type CmoPostFormatShape =
  | "one-liner"
  | "two-line"
  | "prose"
  | "bullets"
  | "numbered"
  | "qa"
  | "labeled-pair"
  | "question";

export interface CmoPostFormatBlueprint {
  id: string;
  name: string;
  category:
    | "micro"
    | "scene"
    | "comparison"
    | "tactical"
    | "contrarian"
    | "teardown"
    | "operator_pov"
    | "qa"
    | "list"
    | "conversational"
    | "humor"
    | "news_share";
  channels: readonly CmoPostFormatChannel[];
  approaches: readonly CmoPostFormatApproach[];
  length: CmoPostFormatLength;
  /** Visual layout shape the Editorial Gate must preserve instead of flattening. */
  shape: CmoPostFormatShape;
  /** Voice profiles permitted to draw this format (`"all"` = any brand voice). */
  voices: "all" | readonly CmoVoiceProfile[];
  /** Brand-agnostic structural blueprint for Step 5A and Step 5B. */
  recipe: string;
  /** Concrete ending rule so consecutive posts never collapse into the same closer. */
  ending: string;
}

const FEED_TEXT: readonly CmoPostFormatChannel[] = [
  "x",
  "linkedin",
  "facebook",
];
const ALL_FEED: readonly CmoPostFormatChannel[] = [
  "x",
  "linkedin",
  "instagram",
  "facebook",
];
const LONG_FEED: readonly CmoPostFormatChannel[] = [
  "linkedin",
  "instagram",
  "facebook",
];

/**
 * 100 curated, brand-agnostic social post formats across 10 archetypes.
 * Designed for genuine variety in length, visual shape, and endings across any
 * industry — zero LinkedIn-broetry, zero fake-anecdote traps, zero hype tropes.
 */
export const CMO_POST_FORMATS: readonly CmoPostFormatBlueprint[] = [
  // =========================================================================
  // 1. MICRO & PUNCHY ONE-LINERS / TWO-LINERS (001-010)
  // =========================================================================
  {
    id: "fmt-001",
    name: "Single-sentence blunt observation",
    category: "micro",
    channels: ["x"],
    approaches: ["educational", "product-led", "social-proof"],
    length: "micro",
    shape: "one-liner",
    voices: "all",
    recipe:
      "Write ONE crisp, concrete sentence (60-130 chars total). No second paragraph, no preamble, no hashtags.",
    ending: "Hard stop after sentence 1. Let the observation stand on its own.",
  },
  {
    id: "fmt-002",
    name: "Two-line assumption vs reality",
    category: "micro",
    channels: ["x", "instagram"],
    approaches: ["educational", "product-led"],
    length: "micro",
    shape: "two-line",
    voices: "all",
    recipe:
      "Line 1: what buyers or teams usually assume (under 85 chars). Blank line. Line 2: what actually happens in practice (under 95 chars).",
    ending: "Stop cleanly on line 2 with no moralizing wrap-up.",
  },
  {
    id: "fmt-003",
    name: "One-line unpopular take",
    category: "micro",
    channels: ["x"],
    approaches: ["educational"],
    length: "micro",
    shape: "one-liner",
    voices: ["bold", "balanced"],
    recipe:
      "Open directly with a defensible contrarian claim about a common industry habit (80-140 chars total). Skip 'Unpopular opinion:' labels.",
    ending: "Stop immediately after the claim.",
  },
  {
    id: "fmt-004",
    name: "Single sharp peer question",
    category: "micro",
    channels: ["x", "linkedin", "facebook"],
    approaches: ["educational"],
    length: "micro",
    shape: "question",
    voices: "all",
    recipe:
      "One short setup sentence naming a real day-to-day tension, followed by one genuinely curious question you would ask a peer.",
    ending: "End on the question mark. Add nothing after it.",
  },
  {
    id: "fmt-005",
    name: "Hard truth in 20 words",
    category: "micro",
    channels: ["x"],
    approaches: ["educational"],
    length: "micro",
    shape: "one-liner",
    voices: ["bold", "balanced"],
    recipe:
      "Maximum 20 words total in plain everyday language explaining why a common shortcut or habit backfires.",
    ending: "Stop under 20 words with no trailing tagline.",
  },
  {
    id: "fmt-006",
    name: "The understated admission",
    category: "micro",
    channels: ["x", "linkedin"],
    approaches: ["educational", "product-led"],
    length: "micro",
    shape: "two-line",
    voices: "all",
    recipe:
      "1-2 candid, grounded sentences naming a quiet operational reality almost everyone in the space recognizes.",
    ending: "Keep the ending understated, never triumphant.",
  },
  {
    id: "fmt-007",
    name: "Cause and delayed effect",
    category: "micro",
    channels: ["x", "instagram"],
    approaches: ["educational", "product-led"],
    length: "micro",
    shape: "two-line",
    voices: "all",
    recipe:
      "Sentence 1: a small upstream choice or shortcut. Sentence 2: the concrete downstream consequence that shows up later.",
    ending: "Stop right after the consequence.",
  },
  {
    id: "fmt-008",
    name: "Input -> output in two lines",
    category: "micro",
    channels: ["x", "instagram", "facebook"],
    approaches: ["product-led", "promotional"],
    length: "micro",
    shape: "two-line",
    voices: "all",
    recipe:
      "Line 1: the exact input or action the customer takes. Line 2: the concrete verified result they get back. Keep total under 150 chars on X.",
    ending:
      "Plain factual close; mention a link only if an offer link is attached.",
  },
  {
    id: "fmt-009",
    name: "Practical rule of thumb",
    category: "micro",
    channels: ["x", "linkedin"],
    approaches: ["educational"],
    length: "micro",
    shape: "one-liner",
    voices: "all",
    recipe:
      "State one concrete, testable heuristic ('If X happens, check Y before doing Z') in 1-2 plain sentences.",
    ending: "Stop cleanly after stating the rule.",
  },
  {
    id: "fmt-010",
    name: "Two-option dilemma",
    category: "micro",
    channels: ["x", "linkedin"],
    approaches: ["educational"],
    length: "micro",
    shape: "question",
    voices: "all",
    recipe:
      "Name the two imperfect trade-offs buyers usually pick between in one crisp line each, then ask which side they lean toward.",
    ending: "End on the question.",
  },

  // =========================================================================
  // 2. RELATABLE SCENES & SPECIFIC MOMENTS (011-020)
  // =========================================================================
  {
    id: "fmt-011",
    name: "The routine moment snapshot",
    category: "scene",
    channels: ALL_FEED,
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Open on a familiar workday or buying moment everyone in the audience recognizes (never invent fake named people or unverified timestamps). Describe the exact friction in 2-3 natural sentences.",
    ending: "Close with one plain operational takeaway.",
  },
  {
    id: "fmt-012",
    name: "The cluttered desk / tab audit",
    category: "scene",
    channels: FEED_TEXT,
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Walk briefly through the exact pieces a buyer juggles to finish one routine task manually. Keep prose natural and grounded.",
    ending: "Name the single bottleneck plainly.",
  },
  {
    id: "fmt-013",
    name: "The recurring internal debate",
    category: "scene",
    channels: FEED_TEXT,
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Open with a realistic generic question teams keep revisiting without deciding. Explain concisely why the debate repeats.",
    ending: "End with a matter-of-fact observation.",
  },
  {
    id: "fmt-014",
    name: "Through the buyer's eyes",
    category: "scene",
    channels: ALL_FEED,
    approaches: ["educational", "product-led", "social-proof"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Write strictly from the customer's or recipient's perspective at the exact moment they evaluate an option, showing what builds or breaks trust.",
    ending: "End from the customer's point of view.",
  },
  {
    id: "fmt-015",
    name: "Right after the milestone",
    category: "scene",
    channels: ALL_FEED,
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Describe what typically happens right after a customer or team hits a big milestone and attention shifts elsewhere, focusing on the mechanics of follow-through.",
    ending: "Close with one grounded sentence on what keeps results steady.",
  },
  {
    id: "fmt-016",
    name: "The off-hours chore",
    category: "scene",
    channels: FEED_TEXT,
    approaches: ["educational"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Highlight one annoying after-hours or manual chore people normalize in this category and question whether it actually produces the result they want.",
    ending: "Stop on a calm reflection or genuine question.",
  },
  {
    id: "fmt-017",
    name: "The surprise on the invoice or receipt",
    category: "scene",
    channels: ALL_FEED,
    approaches: ["educational", "product-led", "promotional"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Zoom in on the exact moment a buyer notices a hidden cost, unexpected delay, or mismatch between what was promised and what arrived.",
    ending: "Close with the concrete standard buyers should expect instead.",
  },
  {
    id: "fmt-018",
    name: "The repeating cycle",
    category: "scene",
    channels: LONG_FEED,
    approaches: ["educational", "product-led"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Trace a predictable multi-week or seasonal cycle buyers fall into (high energy start -> real-world interruption -> stall -> starting over) in 2-3 readable paragraphs.",
    ending: "State plainly what breaks the cycle.",
  },
  {
    id: "fmt-019",
    name: "The slow onboarding reality",
    category: "scene",
    channels: ALL_FEED,
    approaches: ["educational", "promotional"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Describe what buyers actually sit through before getting real value with traditional options in this space, keeping the tone calm and factual.",
    ending: "End on what day-one value should look like instead.",
  },
  {
    id: "fmt-020",
    name: "The blank-page friction",
    category: "scene",
    channels: FEED_TEXT,
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Explain why starting from zero every time creates inconsistent outcomes even for experienced people, and what having a verified baseline changes.",
    ending: "Close cleanly without slogans.",
  },

  // =========================================================================
  // 3. COMPARISONS, CONTRASTS & TRADE-OFFS (021-030)
  // =========================================================================
  {
    id: "fmt-021",
    name: "Old habit vs better approach (labeled pair)",
    category: "comparison",
    channels: ALL_FEED,
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "labeled-pair",
    voices: "all",
    recipe:
      "Two short labeled blocks: 'How most people handle it:' (1-2 concrete sentences) followed by 'What holds up better:' (1-2 concrete sentences). Preserve both labels.",
    ending: "Stop cleanly after the second block.",
  },
  {
    id: "fmt-022",
    name: "Side-by-side verified math",
    category: "comparison",
    channels: ALL_FEED,
    approaches: ["product-led", "promotional", "social-proof"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Compare two concrete options strictly on verified cost, fees, or turnaround from the brief. Zero hype adjectives and zero unverified derived math.",
    ending: "Let the verified comparison stand on its own.",
  },
  {
    id: "fmt-023",
    name: "Fair trade-off (when Option A wins vs Option B)",
    category: "comparison",
    channels: LONG_FEED,
    approaches: ["educational", "product-led"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Be genuinely even-handed: explain clearly when the conventional alternative IS the right choice, then specify the exact situation where the other approach wins.",
    ending: "End on the practical decision rule, not a hard sell.",
  },
  {
    id: "fmt-024",
    name: "Busywork vs real leverage",
    category: "comparison",
    channels: FEED_TEXT,
    approaches: ["educational"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Contrast tidy tasks that feel productive in this field with the smaller set of unglamorous actions that actually drive outcomes.",
    ending: "Close with one grounded line.",
  },
  {
    id: "fmt-025",
    name: "Visible work vs hidden bottleneck",
    category: "comparison",
    channels: FEED_TEXT,
    approaches: ["educational", "product-led"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Separate the obvious part everyone talks about from the quiet upstream bottleneck that actually determines quality or speed. Use readable paragraphs.",
    ending: "End on where attention belongs.",
  },
  {
    id: "fmt-026",
    name: "Ad-hoc vs verified baseline",
    category: "comparison",
    channels: ALL_FEED,
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Show the concrete difference in reliability between winging a process from memory vs running off a documented, checked source of truth.",
    ending: "Stop on a concrete detail.",
  },
  {
    id: "fmt-027",
    name: "One-off effort vs repeatable system",
    category: "comparison",
    channels: LONG_FEED,
    approaches: ["educational", "product-led"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Compare the mental overhead of solving the same problem manually every week against deciding the rules once up front.",
    ending: "Natural conversational close.",
  },
  {
    id: "fmt-028",
    name: "Three-line X contrast",
    category: "comparison",
    channels: ["x"],
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "two-line",
    voices: "all",
    recipe:
      "Line 1: what most teams optimize for. Line 2: what customers actually experience. Line 3: one concrete detail explaining why. Under 190 chars.",
    ending: "Hard stop on line 3.",
  },
  {
    id: "fmt-029",
    name: "Fragmented steps vs single path",
    category: "comparison",
    channels: FEED_TEXT,
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Compare a multi-step fragmented habit from the brief against a unified single-step alternative in 2-3 tight sentences, highlighting where friction enters.",
    ending: "End on the single step that removes the friction.",
  },
  {
    id: "fmt-030",
    name: "Who this is NOT for",
    category: "comparison",
    channels: ALL_FEED,
    approaches: ["product-led", "promotional"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Lead honestly with 1-2 specific buyer types who should NOT choose this approach, then state plainly who it IS built for using verified product facts.",
    ending: "Calm, confident close without begging for clicks.",
  },

  // =========================================================================
  // 4. PRACTICAL FRAMEWORKS, CHECKLISTS & HOW-TOS (031-040)
  // =========================================================================
  {
    id: "fmt-031",
    name: "3-step numbered recipe",
    category: "tactical",
    channels: ALL_FEED,
    approaches: ["educational", "product-led"],
    length: "medium",
    shape: "numbered",
    voices: "all",
    recipe:
      "1 short opening sentence naming the goal, followed by 3 concrete numbered steps (1., 2., 3.). Preserve the numbered list format.",
    ending: "Stop right after step 3 or add one short practical note.",
  },
  {
    id: "fmt-032",
    name: "Quick self-audit test",
    category: "tactical",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "medium",
    shape: "bullets",
    voices: "all",
    recipe:
      "Open with 1 punchy human sentence stating the real stake (never start directly on a bullet or write dry 'Term: definition' glossary bullets), then give 3 concrete diagnostic checks (using '-' bullets) readers can run on their own setup today. Preserve the bullets.",
    ending: "Plain 1-sentence implication after bullet 3.",
  },
  {
    id: "fmt-033",
    name: "Plain internal memo walkthrough",
    category: "tactical",
    channels: LONG_FEED,
    approaches: ["product-led"],
    length: "deep",
    shape: "prose",
    voices: "all",
    recipe:
      "Write like a calm internal product memo explaining how the core workflow operates end to end in 3-4 readable paragraphs. Concrete mechanics, zero hype.",
    ending:
      "Close with one specific detail about what stays under the customer's control.",
  },
  {
    id: "fmt-034",
    name: "One narrow fix you can apply today",
    category: "tactical",
    channels: ALL_FEED,
    approaches: ["educational"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Share one small, immediately usable operational tweak and explain clearly why it prevents a much bigger headache later.",
    ending: "Stop right after explaining the effect.",
  },
  {
    id: "fmt-035",
    name: "Pre-flight verification check",
    category: "tactical",
    channels: LONG_FEED,
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "bullets",
    voices: "all",
    recipe:
      "Open with 1 punchy human sentence naming what breaks when teams rush (never start straight on a bullet or write dry 'Term: definition' glossary bullets), followed by 3 concrete '-' bullets worth checking before shipping or spending.",
    ending: "One concise sentence after the bullets.",
  },
  {
    id: "fmt-036",
    name: "Context-fitting guide",
    category: "tactical",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Explain in plain English how the same core work needs to adapt across two different contexts or buyer stages rather than using one rigid template.",
    ending: "End on a grounded practical note.",
  },
  {
    id: "fmt-037",
    name: "Minimum viable habit",
    category: "tactical",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Outline the smallest realistic version of a practice that a busy person or small team can actually sustain for months without burning out.",
    ending: "Close calmly on sustainability over intensity.",
  },
  {
    id: "fmt-038",
    name: "Power-user / technical workflow walkthrough",
    category: "tactical",
    channels: FEED_TEXT,
    approaches: ["product-led"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Walk concretely through one specific verified product workflow or integration for an experienced buyer who cares about exact mechanics rather than slogans.",
    ending: "End on a practical workflow detail.",
  },
  {
    id: "fmt-039",
    name: "2-minute vendor / option evaluation checklist",
    category: "tactical",
    channels: LONG_FEED,
    approaches: ["educational", "promotional"],
    length: "medium",
    shape: "bullets",
    voices: "all",
    recipe:
      "Open with 1 sharp human sentence naming what buyers miss before signing (never start directly on a bullet or write 'Term: definition' glossary lines), then give 3 concrete evaluation checks (using '-' bullets). Preserve the bullet structure.",
    ending: "Close with one clear consequence of skipping the check.",
  },
  {
    id: "fmt-040",
    name: "The right ratio rule",
    category: "tactical",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Explain why over-indexing on one visible metric or tactic backfires, and describe the healthier balance that compounds over time.",
    ending: "Stop cleanly after the reasoning.",
  },

  // =========================================================================
  // 5. CONTRARIAN TAKES & MYTH-BUSTERS (041-050)
  // =========================================================================
  {
    id: "fmt-041",
    name: "Popular advice that fails in practice",
    category: "contrarian",
    channels: ALL_FEED,
    approaches: ["educational"],
    length: "short",
    shape: "prose",
    voices: ["bold", "balanced"],
    recipe:
      "Quote a common piece of conventional wisdom in this industry in 1 short sentence, then explain calmly why it breaks under real-world constraints.",
    ending: "Close with what works instead.",
  },
  {
    id: "fmt-042",
    name: "Why the reflex fix backfires",
    category: "contrarian",
    channels: FEED_TEXT,
    approaches: ["educational"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Take the first reaction most buyers have when something stalls and trace step by step why it adds cost or friction without fixing the root cause.",
    ending: "Keep the ending logical and understated.",
  },
  {
    id: "fmt-043",
    name: "Systems beat willpower",
    category: "contrarian",
    channels: FEED_TEXT,
    approaches: ["educational"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Reframe a failure people usually blame on effort or discipline as a structural incentive or workflow problem.",
    ending: "Plain, matter-of-fact close.",
  },
  {
    id: "fmt-044",
    name: "The subtle failure mode nobody notices",
    category: "contrarian",
    channels: ALL_FEED,
    approaches: ["educational", "product-led"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Contrast an obvious failure everyone catches immediately with a quieter, plausible-looking mistake that slips straight into production or customer hands.",
    ending: "End on how real verification catches what quick skimming misses.",
  },
  {
    id: "fmt-045",
    name: "Why adding more manual steps lowers quality",
    category: "contrarian",
    channels: FEED_TEXT,
    approaches: ["educational", "product-led"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Challenge the belief that more manual checkpoints equal better results, showing how bottlenecks create rushed decisions and inconsistency.",
    ending: "End on where human judgment actually has the highest leverage.",
  },
  {
    id: "fmt-046",
    name: "Flip the default framing",
    category: "contrarian",
    channels: FEED_TEXT,
    approaches: ["educational"],
    length: "short",
    shape: "prose",
    voices: ["bold", "balanced"],
    recipe:
      "Contrast how the topic in the brief is usually presented (from the seller's side) with what the reader actually cares about first.",
    ending: "End with one clear principle.",
  },
  {
    id: "fmt-047",
    name: "The hidden cost of 'cheap' or 'free'",
    category: "contrarian",
    channels: ALL_FEED,
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Show where a seemingly cheaper or DIY option quietly shifts time, rework, or risk onto the buyer.",
    ending: "End on the true cost to watch.",
  },
  {
    id: "fmt-048",
    name: "Breaking a false trade-off",
    category: "contrarian",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Identify two goals buyers treat as mutually exclusive (e.g., speed vs accuracy, control vs consistency) and explain the real reason they collide.",
    ending: "Close cleanly on how to get both.",
  },
  {
    id: "fmt-049",
    name: "What polished demos leave out",
    category: "contrarian",
    channels: FEED_TEXT,
    approaches: ["educational", "promotional"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Explain what a staged demo or idealized example hides about day-30 real-world usage, and what proof a buyer should insist on seeing first.",
    ending: "Plain, grounded close.",
  },
  {
    id: "fmt-050",
    name: "Why spreading thin kills results",
    category: "contrarian",
    channels: FEED_TEXT,
    approaches: ["educational"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Explain plainly why splitting limited resources across too many fronts produces mediocre results on every single one.",
    ending: "Direct, concise close.",
  },

  // =========================================================================
  // 6. TEARDOWNS, MATH & RECEIPTS (051-060)
  // =========================================================================
  {
    id: "fmt-051",
    name: "Simple verifiable math",
    category: "teardown",
    channels: ALL_FEED,
    approaches: ["educational", "product-led", "promotional"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Walk through one clean, 100% verifiable calculation using only exact numbers from the brief or brand profile. Never invent derived assumptions.",
    ending: "Stop right after the numbers make the point.",
  },
  {
    id: "fmt-052",
    name: "Step-by-step workflow breakdown",
    category: "teardown",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "deep",
    shape: "prose",
    voices: "all",
    recipe:
      "Trace a common real-world process from step one to the exact step where teams stall or errors enter, using 3-4 readable paragraphs.",
    ending: "Name the exact failure point cleanly.",
  },
  {
    id: "fmt-053",
    name: "What the bill actually covers",
    category: "teardown",
    channels: ALL_FEED,
    approaches: ["educational", "promotional"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Break down transparently what a buyer pays for up front versus what actually reaches the end result, staying analytical rather than snarky.",
    ending: "Calm, clear takeaway.",
  },
  {
    id: "fmt-054",
    name: "Root-cause mechanic explainer",
    category: "teardown",
    channels: LONG_FEED,
    approaches: ["educational", "product-led"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Explain the underlying technical or operational reason a common problem keeps happening instead of just describing the symptom.",
    ending: "Plain factual close.",
  },
  {
    id: "fmt-055",
    name: "Under the hood of one feature",
    category: "teardown",
    channels: ALL_FEED,
    approaches: ["product-led"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Open the hood on ONE verified product capability from the crawled site or brand profile, explaining concretely what it inspects, produces, or guarantees.",
    ending: "Stop on the concrete customer outcome.",
  },
  {
    id: "fmt-056",
    name: "How quality checks actually work",
    category: "teardown",
    channels: ALL_FEED,
    approaches: ["product-led", "educational"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Explain clearly how an explicit check or guardrail catches real mistakes before they go live, contrasting it with blind hope or manual spot-checking.",
    ending: "End on what stays reliable as a result.",
  },
  {
    id: "fmt-057",
    name: "Where budget or time quietly leaks",
    category: "teardown",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Examine 2-3 unremarkable places where budgets or hours leak without anyone noticing on a single day, written in clean natural paragraphs.",
    ending: "Plain practical summary.",
  },
  {
    id: "fmt-058",
    name: "The hidden second-order cost",
    category: "teardown",
    channels: FEED_TEXT,
    approaches: ["educational"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Take the visible cost or effort in the brief and explain in 2-3 calm sentences why the indirect ripple effect costs more than the obvious part.",
    ending: "Grounded, understated close.",
  },
  {
    id: "fmt-059",
    name: "One verified data point unpacked",
    category: "teardown",
    channels: ALL_FEED,
    approaches: ["educational", "social-proof"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Lead with ONE verified number or research finding from the brief, then unpack in 2-3 calm sentences what is driving it behind the scenes.",
    ending: "End on the root driver.",
  },
  {
    id: "fmt-060",
    name: "The three-layer mental model",
    category: "teardown",
    channels: LONG_FEED,
    approaches: ["educational", "product-led"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Separate a messy domain into 3 clear responsibilities (decisions, execution, verification/controls) and clarify who or what should own each layer.",
    ending: "Simple, clear close.",
  },

  // =========================================================================
  // 7. BUILD-IN-PUBLIC & OPERATOR POV (061-070)
  // =========================================================================
  {
    id: "fmt-061",
    name: "Why we designed it this way",
    category: "operator_pov",
    channels: ALL_FEED,
    approaches: ["product-led"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Explain one deliberate design decision behind the product in direct first-person 'we' voice, naming the exact customer friction that drove it.",
    ending: "Matter-of-fact close, never self-congratulatory.",
  },
  {
    id: "fmt-062",
    name: "The deliberate boundary",
    category: "operator_pov",
    channels: FEED_TEXT,
    approaches: ["product-led"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "State clearly what our product automates or handles versus the exact decision we deliberately leave in the customer's hands, and why.",
    ending: "Stop right after explaining the boundary.",
  },
  {
    id: "fmt-063",
    name: "What actually mattered most in practice",
    category: "operator_pov",
    channels: LONG_FEED,
    approaches: ["product-led", "educational"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Share a grounded operational lesson about what actually moves reliability or results versus what merely looks impressive on paper. Never invent fake customer anecdotes.",
    ending: "Close on the practical lesson.",
  },
  {
    id: "fmt-064",
    name: "Built to fit existing workflows",
    category: "operator_pov",
    channels: FEED_TEXT,
    approaches: ["product-led"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Speak directly to experienced users who already have tools they like, explaining how our product fits alongside their setup using verified product facts.",
    ending: "End on a concrete integration or compatibility detail.",
  },
  {
    id: "fmt-065",
    name: "The hardest part of doing this well",
    category: "operator_pov",
    channels: LONG_FEED,
    approaches: ["educational", "product-led"],
    length: "deep",
    shape: "prose",
    voices: "all",
    recipe:
      "Be genuinely candid about the hardest unsolved or underappreciated problem in this craft and how to think about it rigorously.",
    ending: "Close with a thoughtful, grounded line.",
  },
  {
    id: "fmt-066",
    name: "Try-before-you-trust philosophy",
    category: "operator_pov",
    channels: ALL_FEED,
    approaches: ["promotional", "product-led"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Explain calmly how a buyer can inspect real output, transparent pricing, or verified terms before committing, using only real facts from the offer.",
    ending: "Plain pointer to the offer if promotional.",
  },
  {
    id: "fmt-067",
    name: "What we refuse to cut corners on",
    category: "operator_pov",
    channels: ALL_FEED,
    approaches: ["product-led"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Name one unglamorous standard or safeguard built into how we work (strictly grounded in brand profile) and why skipping it hurts customers.",
    ending: "Direct, quiet close.",
  },
  {
    id: "fmt-068",
    name: "Pattern seen across the category",
    category: "operator_pov",
    channels: FEED_TEXT,
    approaches: ["educational", "social-proof"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Describe a real pattern across buyers in this space without inventing fake individuals or quotes, focusing on what separates smooth outcomes from stalled ones.",
    ending: "Conversational, grounded close.",
  },
  {
    id: "fmt-069",
    name: "Transparent pricing logic",
    category: "operator_pov",
    channels: ALL_FEED,
    approaches: ["promotional", "product-led"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Explain our real pricing structure plainly and calmly (exact verified numbers only), clarifying what is included and why it is structured that way.",
    ending: "Clean next step if promotional; otherwise stop after the logic.",
  },
  {
    id: "fmt-070",
    name: "Starting from scratch playbook",
    category: "operator_pov",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "deep",
    shape: "numbered",
    voices: "all",
    recipe:
      "Share an honest, opinionated 4-point numbered starting playbook for someone tackling this problem from day one with limited time or budget. Preserve numbered steps.",
    ending: "Plain closing note or optional genuine question.",
  },

  // =========================================================================
  // 8. DIRECT OBJECTION HANDLING & Q&A (071-080)
  // =========================================================================
  {
    id: "fmt-071",
    name: "Skeptical question + straight answer",
    category: "qa",
    channels: ALL_FEED,
    approaches: ["product-led", "promotional"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Open directly with the toughest honest objection a smart buyer raises, then answer it plainly in 2-4 concrete, non-defensive sentences grounded in real product facts.",
    ending: "Stop right after answering the objection.",
  },
  {
    id: "fmt-072",
    name: "Compact Q&A pair",
    category: "qa",
    channels: ["x", "instagram", "facebook"],
    approaches: ["product-led", "promotional", "educational"],
    length: "short",
    shape: "qa",
    voices: "all",
    recipe:
      "Line 1: 'Q: [Real specific question buyers ask]' Blank line. Line 2: 'A: [Blunt, concrete 1-2 sentence answer.]' Preserve the Q: and A: prefixes.",
    ending: "Stop cleanly after the answer.",
  },
  {
    id: "fmt-073",
    name: "Addressing the #1 quality fear",
    category: "qa",
    channels: ALL_FEED,
    approaches: ["product-led"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Name the biggest reason skeptical buyers hesitate to adopt this kind of solution, then explain concretely what mechanism addresses it without promising magic.",
    ending: "Realistic, credible close.",
  },
  {
    id: "fmt-074",
    name: "How control and changes work",
    category: "qa",
    channels: FEED_TEXT,
    approaches: ["product-led"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Answer practically how a customer stays in control or adjusts direction once things are running, sticking strictly to verified product mechanics.",
    ending: "Plain factual close.",
  },
  {
    id: "fmt-075",
    name: "Which option or tier fits",
    category: "qa",
    channels: ALL_FEED,
    approaches: ["promotional", "product-led"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Give a clear, hype-free guide to choosing between two real tiers, options, or entry points from the brand profile so a buyer knows in 10 seconds which fits them.",
    ending: "Calm close; add link pointer only on promotional posts.",
  },
  {
    id: "fmt-076",
    name: "Compatibility / switching-cost answer",
    category: "qa",
    channels: FEED_TEXT,
    approaches: ["product-led"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Answer directly whether a buyer has to throw away what they already use, explaining concretely how the transition or integration works.",
    ending: "Stop cleanly after answering.",
  },
  {
    id: "fmt-077",
    name: "Time-to-first-result answer",
    category: "qa",
    channels: ALL_FEED,
    approaches: ["promotional", "product-led"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Answer honestly how getting started actually works step by step (without inventing fake minute counts not in the brief), contrasting it with bloated setup cycles.",
    ending: "Crisp, factual close.",
  },
  {
    id: "fmt-078",
    name: "Two due-diligence questions every buyer should ask",
    category: "qa",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "medium",
    shape: "numbered",
    voices: "all",
    recipe:
      "Give 2 sharp numbered questions (1., 2.) any buyer should ask before committing money in this category, plus what a solid vs evasive answer sounds like.",
    ending: "End on the second question's litmus test.",
  },
  {
    id: "fmt-079",
    name: "Plain-English translation",
    category: "qa",
    channels: FEED_TEXT,
    approaches: ["educational"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Take one fuzzy industry buzzword or technical term and explain in 2-3 clear sentences what it actually means in day-to-day practice.",
    ending: "Stop cleanly without cynicism.",
  },
  {
    id: "fmt-080",
    name: "What happens next (step-by-step transparency)",
    category: "qa",
    channels: ALL_FEED,
    approaches: ["promotional"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Remove uncertainty by stating plainly what happens right after someone signs up, joins, or tries the offer — strictly from verified offer details.",
    ending: "Clean offer link pointer.",
  },

  // =========================================================================
  // 9. LISTS, PATTERNS & SIGNALS (081-090)
  // =========================================================================
  {
    id: "fmt-081",
    name: "3 observable warning signs",
    category: "list",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "medium",
    shape: "bullets",
    voices: "all",
    recipe:
      "Open with 1 concrete human sentence stating the symptom (never start directly on a bullet or write dry 'Term: definition' glossary bullets), then name 3 observable signs (using '-' bullets, full natural phrases) that the setup is quietly costing results. Preserve bullets.",
    ending: "One concise takeaway line after bullet 3.",
  },
  {
    id: "fmt-082",
    name: "4 things a solid plan locks in early",
    category: "list",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "medium",
    shape: "bullets",
    voices: "all",
    recipe:
      "Open with 1 crisp sentence explaining what gets chaotic without early decisions (never start straight on a bullet or write 'Term: definition' glossary lines), then list 4 specific decisions (using '-' bullets) that belong up front.",
    ending: "Plain 1-sentence summary.",
  },
  {
    id: "fmt-083",
    name: "3 quiet ways trust erodes",
    category: "list",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "medium",
    shape: "bullets",
    voices: "all",
    recipe:
      "Open with 1 sharp human line naming why trust drops quietly (never start directly on a bullet or write 'Term: definition' glossary lines), then list 3 specific non-obvious mistakes (using '-' bullets).",
    ending: "Stop cleanly after bullet 3.",
  },
  {
    id: "fmt-084",
    name: "Short 3-bullet X take",
    category: "list",
    channels: ["x"],
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "bullets",
    voices: "all",
    recipe:
      "1 punchy human opening hook line (never start directly on a bullet and never write 'Term: definition' glossary bullets) followed by 3 crisp '-' bullet lines (max 9 words each). Keep total under 210 chars and preserve the 3 bullets.",
    ending: "Hard stop on bullet 3 — no wrap-up line.",
  },
  {
    id: "fmt-085",
    name: "What holds up vs what breaks under pressure",
    category: "list",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "medium",
    shape: "labeled-pair",
    voices: "all",
    recipe:
      "Two compact labeled groups ('What holds up:' and 'What breaks:') with 2-3 specific items each. Preserve both labels.",
    ending: "End naturally without an aphorism.",
  },
  {
    id: "fmt-086",
    name: "Your part vs our part",
    category: "list",
    channels: ALL_FEED,
    approaches: ["product-led"],
    length: "short",
    shape: "labeled-pair",
    voices: "all",
    recipe:
      "Two concise labeled lines or short blocks: 'You decide:' (verified customer decisions) and 'We handle:' (verified product execution). Preserve both labels.",
    ending: "Stop cleanly after the second block.",
  },
  {
    id: "fmt-087",
    name: "3-point reader self-check",
    category: "list",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "short",
    shape: "bullets",
    voices: "all",
    recipe:
      "Open with 1 concrete sentence inviting readers to inspect the topic from a first-time buyer's seat (never start straight on a bullet or write dry 'Term: definition' glossary bullets), followed by 3 concrete '-' bullets. Preserve the bullet list.",
    ending: "Plain 1-line close.",
  },
  {
    id: "fmt-088",
    name: "3 reasons the default fails + 1 fix",
    category: "list",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "medium",
    shape: "bullets",
    voices: "all",
    recipe:
      "Open with 1 sharp human line naming the broken default (never start directly on a bullet or write 'Term: definition' glossary lines), then give 3 concrete '-' bullets explaining why it breaks, followed by 1 clear fix. Preserve the bullets.",
    ending: "End on the fix.",
  },
  {
    id: "fmt-089",
    name: "The 3-step chain of friction",
    category: "list",
    channels: FEED_TEXT,
    approaches: ["educational"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Trace the exact 3 sequential bottlenecks in the brief's topic in 2 tight, conversational sentences.",
    ending: "Stop cleanly with no wrap-up.",
  },
  {
    id: "fmt-090",
    name: "What compounds only after month one",
    category: "list",
    channels: LONG_FEED,
    approaches: ["educational", "product-led", "social-proof"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Describe the second-order benefits that only show up after steady follow-through over 60-90 days, explaining why quitting early hides the payoff.",
    ending: "Calm closing note.",
  },

  // =========================================================================
  // 10. CONVERSATIONAL NOTES, OBSERVATIONS & SOFT OFFERS (091-100)
  // =========================================================================
  {
    id: "fmt-091",
    name: "Casual peer check-in",
    category: "conversational",
    channels: ["x", "linkedin", "facebook"],
    approaches: ["educational"],
    length: "short",
    shape: "question",
    voices: ["bold", "balanced"],
    recipe:
      "Write like you are asking a smart group of peers a genuine operational question about how they handle one specific problem right now.",
    ending: "End on the question mark.",
  },
  {
    id: "fmt-092",
    name: "Quiet market shift observation",
    category: "conversational",
    channels: ALL_FEED,
    approaches: ["educational"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Note a real shift happening among buyers in this category in calm, observational prose grounded in the brief — zero sensationalism.",
    ending: "End on what this means practically for buyers this quarter.",
  },
  {
    id: "fmt-093",
    name: "Short note on what actually held up",
    category: "conversational",
    channels: LONG_FEED,
    approaches: ["educational", "social-proof"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Share one grounded operational takeaway or verified customer outcome in warm, straightforward prose without hype or clichés.",
    ending: "End simply with no slogan.",
  },
  {
    id: "fmt-094",
    name: "Anti-hype plain intro",
    category: "conversational",
    channels: ALL_FEED,
    approaches: ["promotional"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Explain what we offer in 2-3 completely plain, hype-free sentences as if answering 'so what do you actually do?' over coffee. Include exact verified pricing/terms.",
    ending: "Calm offer pointer.",
  },
  {
    id: "fmt-095",
    name: "Judge it with your own eyes",
    category: "conversational",
    channels: ALL_FEED,
    approaches: ["promotional"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Skip the sales pitch: invite the buyer to test, preview, or verify the concrete offer on their own real case before making a bigger commitment.",
    ending: "Direct, plain pointer to the offer.",
  },
  {
    id: "fmt-096",
    name: "Empathetic reflection on a real frustration",
    category: "conversational",
    channels: LONG_FEED,
    approaches: ["educational"],
    length: "deep",
    shape: "prose",
    voices: "all",
    recipe:
      "Write a thoughtful 3-4 paragraph reflection on why smart people genuinely dislike a broken part of this category — focusing on clarity and empathy rather than cynicism.",
    ending: "Close on a resonant, understated note.",
  },
  {
    id: "fmt-097",
    name: "One-paragraph X sharp observation",
    category: "conversational",
    channels: ["x"],
    approaches: ["educational"],
    length: "short",
    shape: "prose",
    voices: ["bold", "balanced"],
    recipe:
      "Write ONE cohesive 2-3 sentence paragraph (no line breaks, 145-220 chars) voicing a sharp, relatable observation about a real friction in this space.",
    ending: "Stop cleanly at the end of the paragraph.",
  },
  {
    id: "fmt-098",
    name: "Timing and preparation note",
    category: "conversational",
    channels: ALL_FEED,
    approaches: ["educational"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Make a calm observation about why doing the groundwork before a crunch moment matters more than scrambling once the crunch arrives.",
    ending: "End naturally without pitching.",
  },
  {
    id: "fmt-099",
    name: "Direct note to one exact situation",
    category: "conversational",
    channels: ALL_FEED,
    approaches: ["promotional"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Call out one exact, recognizable situation a buyer is in right now and present the verified offer calmly as a direct fit for that case.",
    ending: "Clean offer pointer.",
  },
  {
    id: "fmt-100",
    name: "Calm editorial essayette",
    category: "conversational",
    channels: ALL_FEED,
    approaches: ["educational"],
    length: "medium",
    shape: "prose",
    voices: "all",
    recipe:
      "Write 2-3 calm, reflective paragraphs unpacking the core tension in the brief with plain everyday language and zero rhetorical flourishes.",
    ending: "End on a plain, grounded thought.",
  },

  // =========================================================================
  // 11. INDUSTRY HUMOR, SATIRE & MEME FORMATS (101-110)
  // =========================================================================
  {
    id: "fmt-101",
    name: "Expectation vs reality meme",
    category: "humor",
    channels: ALL_FEED,
    approaches: ["educational"],
    length: "micro",
    shape: "labeled-pair",
    voices: ["bold", "balanced"],
    recipe:
      "Two short deadpan labeled lines contrasting the polished industry promise against the absurd everyday reality (e.g. 'What the brochure says:' / 'What actually happens on Friday afternoon:'). Preserve both labels; zero product pitch.",
    ending: "Hard stop on the punchline -- never explain the joke.",
  },
  {
    id: "fmt-102",
    name: "Deadpan industry dialogue",
    category: "humor",
    channels: ALL_FEED,
    approaches: ["educational"],
    length: "short",
    shape: "labeled-pair",
    voices: ["bold", "balanced"],
    recipe:
      "Write a crisp 2-to-4-line overheard-style dialogue between two recognizable industry roles highlighting a painfully familiar absurdity (e.g. 'Client:' / 'Team:'). Keep it dry, specific, and zero-pitch.",
    ending: "End abruptly on the funniest deadpan line.",
  },
  {
    id: "fmt-103",
    name: "Satirical industry patch notes",
    category: "humor",
    channels: ["x", "linkedin", "facebook"],
    approaches: ["educational"],
    length: "short",
    shape: "bullets",
    voices: ["bold", "balanced"],
    recipe:
      "Write a short fake release-note or changelog entry mocking a universal industry habit with 3 dry '-' bullets ('Fixed:', 'Known issue:', 'Won't fix:'). Preserve bullets; zero corporate moralizing.",
    ending: "Stop right after bullet 3 on the driest known issue.",
  },
  {
    id: "fmt-104",
    name: "Industry starter pack",
    category: "humor",
    channels: ALL_FEED,
    approaches: ["educational"],
    length: "short",
    shape: "bullets",
    voices: ["bold", "balanced"],
    recipe:
      "One short title line naming the recognizable industry archetype, followed by 4 hyperspecific '-' bullets that insiders immediately recognize and laugh at. Preserve bullets; zero sales pitch.",
    ending: "Stop on bullet 4 without a lecture or CTA.",
  },
  {
    id: "fmt-105",
    name: "Dry one-liner industry roast",
    category: "humor",
    channels: ["x", "instagram"],
    approaches: ["educational"],
    length: "micro",
    shape: "one-liner",
    voices: ["bold", "balanced"],
    recipe:
      "Write ONE sharp, deadpan insider joke (65-140 chars total) poking fun at an absurd common habit in the buyer's industry. Never punch down on customers; punch at broken defaults and bureaucracy.",
    ending: "Hard stop after sentence 1. Never explain why it is funny.",
  },
  {
    id: "fmt-106",
    name: "Honest industry translator",
    category: "humor",
    channels: ALL_FEED,
    approaches: ["educational"],
    length: "short",
    shape: "labeled-pair",
    voices: ["bold", "balanced"],
    recipe:
      "Translate 2-3 polite corporate or industry phrases into what people actually mean ('What they say:' / 'What they mean:'). Keep each pair tight, dry, and painfully accurate.",
    ending: "Stop on the sharpest translation.",
  },
  {
    id: "fmt-107",
    name: "Suspiciously specific status update",
    category: "humor",
    channels: ["x", "linkedin", "facebook"],
    approaches: ["educational"],
    length: "short",
    shape: "prose",
    voices: ["bold", "balanced"],
    recipe:
      "Write a dry 2-3 sentence mock out-of-office note, meeting invite, or status update that satirizes a universal operational bottleneck everyone in the space silently endures.",
    ending: "Close deadpan in character with zero explanation.",
  },
  {
    id: "fmt-108",
    name: "Visual meme caption + punchline",
    category: "humor",
    channels: ALL_FEED,
    approaches: ["educational"],
    length: "micro",
    shape: "two-line",
    voices: ["bold", "balanced"],
    recipe:
      "Line 1: crisp setup naming the relatable industry situation (under 90 chars). Blank line. Line 2: short deadpan punchline designed to pair with a clean editorial visual meme or satirical diagram.",
    ending: "Stop cleanly on line 2 -- let the visual and punchline breathe.",
  },
  {
    id: "fmt-109",
    name: "Stages of an industry mess",
    category: "humor",
    channels: ["x", "linkedin", "instagram"],
    approaches: ["educational"],
    length: "short",
    shape: "numbered",
    voices: ["bold", "balanced"],
    recipe:
      "Write a dry 4-step escalating timeline (1., 2., 3., 4. or Week 1 / Week 2 / Week 4 / Week 6) showing how a tiny optimistic decision turns into an absurd industry comedy of errors. Preserve numbering.",
    ending: "End on the punchline step with no wrap-up moral.",
  },
  {
    id: "fmt-110",
    name: "Deadpan industry bingo",
    category: "humor",
    channels: ALL_FEED,
    approaches: ["educational"],
    length: "short",
    shape: "bullets",
    voices: ["bold", "balanced"],
    recipe:
      "Open with a 1-line insider prompt ('You know you are in [industry/situation] when:') followed by 3-4 sharp, hyper-relatable '-' bullets people immediately want to send to a coworker. Preserve bullets.",
    ending: "Stop after the final bullet.",
  },

  // =========================================================================
  // 12. SELF-CONTAINED NEWS-SHARE & COMMUNITY ALERT FORMATS
  // =========================================================================
  {
    id: "news-breaking-alert",
    name: "Breaking / NEWS alert + buyer impact",
    category: "news_share",
    channels: ALL_FEED,
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "two-line",
    voices: ["bold", "balanced"],
    recipe:
      "Open directly with 'BREAKING:' (only for major same-day shifts) or 'NEWS:' followed immediately by the concrete development in plain English (who announced, launched, or changed what, assuming the reader has not seen the story yet). Blank line. Then 1-2 short lines on what it actually means for buyers or builders. Put the verified source URL in firstComment on X, LinkedIn, or Facebook.",
    ending: "Stop cleanly after the practical impact with no sales pitch.",
  },
  {
    id: "news-plain-update",
    name: "Sober NEWS headline + operational impact",
    category: "news_share",
    channels: ALL_FEED,
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "two-line",
    voices: "all",
    recipe:
      "Open with 'NEWS:' or a crisp plain factual headline stating who announced, released, or changed what in everyday language (zero hype, zero assumed prior knowledge). Blank line. Follow with 1-2 concise sentences explaining the concrete operational consequence for buyers or teams in this space. Put the verified source URL in firstComment on X, LinkedIn, or Facebook.",
    ending: "Stop cleanly on the operational takeaway.",
  },
  {
    id: "news-community-share",
    name: "Community heads-up news share",
    category: "news_share",
    channels: ALL_FEED,
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "prose",
    voices: "all",
    recipe:
      "Open with a friendly community heads-up ('Worth putting on your radar today:', 'Just spotted this for everyone building in [space]:', or 'Notable shift announced today:') that clearly summarizes what happened first so the reader learns the news from us. Then give 1-2 practical sentences on what it means for our community. Put the verified source URL in firstComment on X, LinkedIn, or Facebook.",
    ending:
      "Close warmly on the practical takeaway or a genuine peer question.",
  },
  {
    id: "news-fact-then-take",
    name: "Plain news fact then sharp take",
    category: "news_share",
    channels: ALL_FEED,
    approaches: ["educational", "product-led"],
    length: "short",
    shape: "two-line",
    voices: "all",
    recipe:
      "Line 1 plainly states the concrete news event (who announced, launched, or changed what, with zero assumed prior knowledge). Blank line. Follow with our sharp, grounded point of view or the practical detail most people are missing. Put the verified source URL in firstComment on X, LinkedIn, or Facebook.",
    ending: "Stop cleanly after the take without moralizing filler.",
  },
  {
    id: "news-three-line-brief",
    name: "Three-line news digest",
    category: "news_share",
    channels: ALL_FEED,
    approaches: ["educational", "product-led"],
    length: "medium",
    shape: "bullets",
    voices: "all",
    recipe:
      "Write a crisp 3-part self-contained news brief: start with 'NEWS:' or a plain 1-line headline stating who did what, followed by 2 short '-' bullets covering what changed and why it matters for our community. Preserve the scannable bullet layout and put the verified source URL in firstComment on X, LinkedIn, or Facebook.",
    ending: "Stop cleanly after the why-it-matters bullet.",
  },
];

export type CmoHookOpenerCategory =
  | "truths"
  | "lessons"
  | "opinions"
  | "patterns"
  | "skills"
  | "reminders";

export interface CmoHookOpener {
  id: string;
  category: CmoHookOpenerCategory;
  opener: string;
  voices: "all" | readonly CmoVoiceProfile[];
  channels: readonly CmoPostFormatChannel[];
}

const HOOK_OPENER_CHANNELS: readonly CmoPostFormatChannel[] = ["x", "linkedin"];

/**
 * Curated, brand-safe first-words opening hooks for X and LinkedIn feed posts.
 * Zero fake-age/fake-mentor traps, zero bro-etry spam, and voice-profile gated
 * so formal brands only draw sober editorial openers.
 */
export const CMO_HOOK_OPENERS: readonly CmoHookOpener[] = [
  // Patterns
  {
    id: "hook-001",
    category: "patterns",
    opener: "A pattern we've noticed:",
    voices: "all",
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-002",
    category: "patterns",
    opener: "Observation:",
    voices: "all",
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-003",
    category: "patterns",
    opener: "One of the quickest ways to lose a buyer:",
    voices: "all",
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-004",
    category: "patterns",
    opener: "The sharpest teams have this in common:",
    voices: "all",
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-005",
    category: "patterns",
    opener: "What most teams miss:",
    voices: "all",
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-006",
    category: "patterns",
    opener: "Underrated sign of a strong team:",
    voices: "all",
    channels: HOOK_OPENER_CHANNELS,
  },
  // Truths
  {
    id: "hook-007",
    category: "truths",
    opener: "Hard truth:",
    voices: ["bold", "balanced"],
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-008",
    category: "truths",
    opener: "Underrated truth:",
    voices: ["bold", "balanced"],
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-009",
    category: "truths",
    opener: "No one tells you this when you start:",
    voices: ["bold", "balanced"],
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-010",
    category: "truths",
    opener: "The uncomfortable truth:",
    voices: ["bold", "balanced"],
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-011",
    category: "truths",
    opener: "Truth most teams learn the hard way:",
    voices: ["bold", "balanced"],
    channels: HOOK_OPENER_CHANNELS,
  },
  // Lessons
  {
    id: "hook-012",
    category: "lessons",
    opener: "The expensive way to learn this:",
    voices: ["bold", "balanced"],
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-013",
    category: "lessons",
    opener: "One thing we've learned:",
    voices: "all",
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-014",
    category: "lessons",
    opener: "What actually works:",
    voices: "all",
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-015",
    category: "lessons",
    opener: "A lesson worth learning early:",
    voices: "all",
    channels: HOOK_OPENER_CHANNELS,
  },
  // Opinions (bold and balanced voices only)
  {
    id: "hook-016",
    category: "opinions",
    opener: "Hot take:",
    voices: ["bold", "balanced"],
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-017",
    category: "opinions",
    opener: "A hill we'll die on:",
    voices: ["bold", "balanced"],
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-018",
    category: "opinions",
    opener: "Strong opinion:",
    voices: ["bold", "balanced"],
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-019",
    category: "opinions",
    opener: "The future belongs to teams who",
    voices: ["bold", "balanced"],
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-020",
    category: "opinions",
    opener: "Most advice gets this backwards:",
    voices: ["bold", "balanced"],
    channels: HOOK_OPENER_CHANNELS,
  },
  // Skills
  {
    id: "hook-021",
    category: "skills",
    opener: "A lost skill:",
    voices: "all",
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-022",
    category: "skills",
    opener: "Underrated skill:",
    voices: "all",
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-023",
    category: "skills",
    opener: "One of the most overlooked skills:",
    voices: "all",
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-024",
    category: "skills",
    opener: "How to actually get ahead:",
    voices: ["bold", "balanced"],
    channels: HOOK_OPENER_CHANNELS,
  },
  // Reminders
  {
    id: "hook-025",
    category: "reminders",
    opener: "Reminder:",
    voices: "all",
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-026",
    category: "reminders",
    opener: "Quick reality check:",
    voices: ["bold", "balanced"],
    channels: HOOK_OPENER_CHANNELS,
  },
  {
    id: "hook-027",
    category: "reminders",
    opener: "Worth remembering:",
    voices: "all",
    channels: HOOK_OPENER_CHANNELS,
  },
];

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function targetLengthWeight(
  channel: CmoPostFormatChannel,
  length: CmoPostFormatLength,
): number {
  if (channel === "x") {
    if (length === "micro") return 0.32;
    if (length === "short") return 0.46;
    return 0.22;
  }
  if (channel === "tiktok" || channel === "youtube") {
    if (length === "short") return 0.55;
    if (length === "medium") return 0.35;
    return 0.1;
  }
  if (length === "short") return 0.3;
  if (length === "medium") return 0.5;
  if (length === "deep") return 0.15;
  return 0.05;
}

function normalizeChannel(raw: string): CmoPostFormatChannel | null {
  const ch = raw.trim().toLowerCase();
  if (
    ch === "x" ||
    ch === "linkedin" ||
    ch === "instagram" ||
    ch === "facebook" ||
    ch === "tiktok" ||
    ch === "youtube"
  ) {
    return ch;
  }
  return null;
}

function normalizeApproach(
  raw: string | null | undefined,
): CmoPostFormatApproach {
  const ap = raw?.trim().toLowerCase();
  if (
    ap === "educational" ||
    ap === "product-led" ||
    ap === "promotional" ||
    ap === "social-proof"
  ) {
    return ap;
  }
  return "educational";
}

function voiceAllowed(
  item: { voices: "all" | readonly CmoVoiceProfile[] },
  voiceProfile: CmoVoiceProfile,
): boolean {
  return item.voices === "all" || item.voices.includes(voiceProfile);
}

function createSeededRand(seedKey: string): () => number {
  let state = fnv1a32(seedKey);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithRand<T>(values: readonly T[], rand: () => number): T[] {
  const copy = [...values];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

const NEWS_SLOT_ANGLES = new Set([
  "news_share",
  "breaking_news",
  "news_reaction",
  "news",
]);

const NEWS_WHY_RE =
  /\b(?:daily\s+news|industry\s+news|breaking\s+news|news\s+(?:reaction|share|alert|shift|update)|today'?s\s+news|react(?:ing)?\s+to\s+.*news)\b/i;

const NEWS_BRIEF_RE =
  /(?:^\s*(?:BREAKING|NEWS)\s*:|\b(?:dn-[a-f0-9]{6,}|daily\s+news|breaking\s+news|news\s+reaction|news\s+share)\b)/i;

/**
 * Whether a calendar slot / piece is a timely industry-news share or reaction
 * that must use a self-contained `news_share` blueprint and skip generic
 * evergreen hook openers.
 */
export function isCmoNewsSlot(item: {
  angle?: string | null;
  brief?: string | null;
  why?: string | null;
}): boolean {
  const rawAngle = item.angle?.trim().toLowerCase() ?? "";
  if (NEWS_SLOT_ANGLES.has(rawAngle)) return true;
  if (item.why && NEWS_WHY_RE.test(item.why)) return true;
  if (item.brief && NEWS_BRIEF_RE.test(item.brief)) return true;
  return false;
}

/**
 * Maps each editorial slot angle to its aligned blueprint categories so
 * format blueprints reinforce the assigned angle instead of pulling against it.
 * Falls back to the full exactPool when a narrow channel/approach slice has no
 * matching category.
 */
export const ANGLE_TO_BLUEPRINT_CATEGORIES: Readonly<
  Record<string, readonly CmoPostFormatBlueprint["category"][]>
> = {
  contrarian: ["contrarian", "micro", "comparison"],
  myth_buster: ["contrarian", "comparison", "teardown", "qa"],
  teardown: ["teardown", "comparison", "tactical", "list"],
  walkthrough: ["tactical", "teardown", "list", "scene"],
  receipt: ["teardown", "comparison", "operator_pov", "scene", "micro"],
  founder_pov: ["operator_pov", "conversational", "scene", "contrarian"],
  relatable_hook: ["scene", "conversational", "micro", "qa"],
  industry_humor: ["humor"],
  news_share: ["news_share"],
  breaking_news: ["news_share"],
};

/**
 * Deterministically assigns varied, non-repeating format blueprints from
 * `CMO_POST_FORMATS` across a month's slots/pieces.
 *
 * Guarantees:
 * - Never reuses a format id on the same channel until the eligible pool is
 *   exhausted.
 * - Avoids back-to-back identical categories and lengths on the same channel.
 * - Balances length tiers per channel (e.g., X mixes crisp 60-140 char micro
 *   takes with short and medium posts; LinkedIn mixes short, medium, and deep).
 * - Respects `voiceProfile` so formal/regulated brands never draw irreverent
 *   or spicy formats.
 */
export function assignCmoPostFormats<
  T extends {
    id: string;
    channel: string;
    approach?: string | null;
    angle?: string | null;
    brief?: string | null;
    why?: string | null;
    date: string;
    time?: string | null;
    format?: string | null;
  },
>(
  items: readonly T[],
  options?: {
    voiceProfile?: CmoVoiceProfile;
    seedKey?: string;
  },
): Map<string, CmoPostFormatBlueprint> {
  const result = new Map<string, CmoPostFormatBlueprint>();
  if (items.length === 0) return result;

  const voiceProfile = options?.voiceProfile ?? "balanced";
  const rand = createSeededRand(options?.seedKey ?? "cmo-post-formats-v1");

  const usedByChannel = new Map<string, Set<string>>();
  const usedGlobal = new Set<string>();
  const lastCategoryByChannel = new Map<string, string>();
  const lastLengthByChannel = new Map<string, CmoPostFormatLength>();
  const lengthCountsByChannel = new Map<
    string,
    Map<CmoPostFormatLength, number>
  >();

  const ordered = [...items].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.time ?? "").localeCompare(b.time ?? "") ||
      a.id.localeCompare(b.id),
  );

  const NON_TEXT_FORMATS = new Set([
    "article",
    "newsletter",
    "blog",
    "video",
    "reel",
    "short",
    "talking_video",
    "talking-video",
  ]);

  for (const item of ordered) {
    // Only assign text-post copy formats to social feed posts (skip articles, newsletters, and videos).
    const fmt = item.format?.trim().toLowerCase() ?? "";
    if (NON_TEXT_FORMATS.has(fmt)) continue;

    const channel = normalizeChannel(item.channel);
    if (!channel || channel === "tiktok" || channel === "youtube") continue;
    const approach = normalizeApproach(item.approach);
    const rawAngle = item.angle?.trim().toLowerCase() ?? "";

    const wantsHumor =
      voiceProfile !== "formal" &&
      (rawAngle === "industry_humor" ||
        item.approach?.trim().toLowerCase() === "entertainment");

    const wantsNews = !wantsHumor && isCmoNewsSlot(item);

    const humorPool = wantsHumor
      ? CMO_POST_FORMATS.filter(
          (bp) =>
            bp.category === "humor" &&
            bp.channels.includes(channel) &&
            voiceAllowed(bp, voiceProfile),
        )
      : [];

    const newsPool = wantsNews
      ? CMO_POST_FORMATS.filter(
          (bp) =>
            bp.category === "news_share" &&
            bp.channels.includes(channel) &&
            voiceAllowed(bp, voiceProfile),
        )
      : [];

    const exactPool =
      humorPool.length > 0
        ? humorPool
        : newsPool.length > 0
          ? newsPool
          : CMO_POST_FORMATS.filter(
              (bp) =>
                bp.category !== "humor" &&
                bp.category !== "news_share" &&
                bp.channels.includes(channel) &&
                bp.approaches.includes(approach) &&
                voiceAllowed(bp, voiceProfile),
            );
    if (exactPool.length === 0) continue;

    const alignedCategories =
      !wantsHumor && !wantsNews
        ? ANGLE_TO_BLUEPRINT_CATEGORIES[rawAngle]
        : undefined;
    const anglePool =
      alignedCategories && alignedCategories.length > 0
        ? exactPool.filter((bp) => alignedCategories.includes(bp.category))
        : [];
    const activePool = anglePool.length > 0 ? anglePool : exactPool;

    const chUsed = usedByChannel.get(channel) ?? new Set<string>();
    const breakingAlertBp =
      rawAngle === "breaking_news"
        ? activePool.find(
            (bp) => bp.id === "news-breaking-alert" && !chUsed.has(bp.id),
          )
        : undefined;
    const unusedBoth = activePool.filter(
      (bp) => !usedGlobal.has(bp.id) && !chUsed.has(bp.id),
    );
    const unusedChannel = activePool.filter((bp) => !chUsed.has(bp.id));
    const candidates = breakingAlertBp
      ? [breakingAlertBp]
      : unusedBoth.length > 0
        ? unusedBoth
        : unusedChannel.length > 0
          ? unusedChannel
          : activePool;

    const lastCat = lastCategoryByChannel.get(channel);
    const lastLen = lastLengthByChannel.get(channel);
    const lenMap =
      lengthCountsByChannel.get(channel) ??
      new Map<CmoPostFormatLength, number>();
    const totalForCh = [...lenMap.values()].reduce((a, b) => a + b, 0) + 1;

    let best = candidates[0]!;
    let bestScore = -Infinity;
    for (const bp of candidates) {
      const currentShare = (lenMap.get(bp.length) ?? 0) / totalForCh;
      const deficit = targetLengthWeight(channel, bp.length) - currentShare;
      const catPenalty = bp.category === lastCat ? -2.0 : 0;
      const lenPenalty = bp.length === lastLen ? -0.6 : 0;
      const breakingBonus =
        rawAngle === "breaking_news" && bp.id === "news-breaking-alert"
          ? 2.5
          : 0;
      const score =
        deficit * 3.0 + catPenalty + lenPenalty + breakingBonus + rand() * 1.4;
      if (score > bestScore) {
        bestScore = score;
        best = bp;
      }
    }

    result.set(item.id, best);
    usedGlobal.add(best.id);
    chUsed.add(best.id);
    usedByChannel.set(channel, chUsed);
    lastCategoryByChannel.set(channel, best.category);
    lastLengthByChannel.set(channel, best.length);
    lenMap.set(best.length, (lenMap.get(best.length) ?? 0) + 1);
    lengthCountsByChannel.set(channel, lenMap);
  }

  return result;
}

const HOOK_OPENER_TARGET_RATE = 0.25;

const NON_HOOK_OPENER_FORMATS = new Set([
  "article",
  "newsletter",
  "blog",
  "issue",
  "video",
  "wide_video",
  "feed_video",
  "reel",
  "short",
  "talking_video",
  "talking-video",
  "story",
  "thread",
]);

const EXCLUDED_HOOK_OPENER_CATEGORIES = new Set<
  CmoPostFormatBlueprint["category"]
>(["humor", "news_share", "qa", "micro"]);

const EXCLUDED_HOOK_OPENER_SHAPES = new Set<CmoPostFormatShape>([
  "qa",
  "labeled-pair",
  "one-liner",
  "two-line",
  "question",
]);

function isHookOpenerEligible(
  item: {
    id: string;
    channel: string;
    approach?: string | null;
    angle?: string | null;
    brief?: string | null;
    why?: string | null;
    format?: string | null;
    videoOf?: string | null;
  },
  blueprint: CmoPostFormatBlueprint | undefined,
): boolean {
  if (item.videoOf) return false;
  const channel = normalizeChannel(item.channel);
  if (channel !== "x" && channel !== "linkedin") return false;
  const fmt = item.format?.trim().toLowerCase() ?? "";
  if (NON_HOOK_OPENER_FORMATS.has(fmt)) return false;
  const rawApproach = item.approach?.trim().toLowerCase() ?? "";
  const rawAngle = item.angle?.trim().toLowerCase() ?? "";
  if (
    rawApproach === "promotional" ||
    rawApproach === "entertainment" ||
    rawAngle === "industry_humor" ||
    isCmoNewsSlot(item)
  ) {
    return false;
  }
  if (blueprint) {
    if (blueprint.length === "micro") return false;
    if (EXCLUDED_HOOK_OPENER_CATEGORIES.has(blueprint.category)) return false;
    if (EXCLUDED_HOOK_OPENER_SHAPES.has(blueprint.shape)) return false;
  }
  return true;
}

/**
 * Deterministically assigns curated opening hooks from `CMO_HOOK_OPENERS` to
 * ~25% of eligible X and LinkedIn feed posts across a month.
 *
 * Guarantees:
 * - Zero duplicate openers across the entire month/batch.
 * - Never assigns opening hooks to two consecutive posts on the same channel.
 * - Respects `voiceProfile` so formal brands only draw sober openers.
 * - Skips promotional hard-sell slots, news-share slots, humor/Q&A/micro/labeled-pair
 *   formats, and non-feed formats (videos, stories, threads, articles, newsletters).
 */
export function assignCmoHookOpeners<
  T extends {
    id: string;
    channel: string;
    approach?: string | null;
    angle?: string | null;
    brief?: string | null;
    why?: string | null;
    date: string;
    time?: string | null;
    format?: string | null;
    videoOf?: string | null;
  },
>(
  items: readonly T[],
  options?: {
    voiceProfile?: CmoVoiceProfile;
    seedKey?: string;
    formatsById?: ReadonlyMap<string, CmoPostFormatBlueprint>;
  },
): Map<string, CmoHookOpener> {
  const result = new Map<string, CmoHookOpener>();
  if (items.length === 0) return result;

  const voiceProfile = options?.voiceProfile ?? "balanced";
  const rand = createSeededRand(
    `${options?.seedKey ?? "cmo-hook-openers-v1"}::hook-openers`,
  );

  const ordered = [...items].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.time ?? "").localeCompare(b.time ?? "") ||
      a.id.localeCompare(b.id),
  );

  const byChannel = new Map<CmoPostFormatChannel, T[]>();
  for (const item of ordered) {
    const channel = normalizeChannel(item.channel);
    if (channel !== "x" && channel !== "linkedin") continue;
    const list = byChannel.get(channel) ?? [];
    list.push(item);
    byChannel.set(channel, list);
  }

  // Step 1: pick ~25% of eligible posts per channel with no adjacent channel slots.
  const selectedIds = new Set<string>();
  for (const channel of HOOK_OPENER_CHANNELS) {
    const channelItems = byChannel.get(channel);
    if (!channelItems || channelItems.length === 0) continue;

    const eligibleIndices: number[] = [];
    for (let i = 0; i < channelItems.length; i += 1) {
      const item = channelItems[i]!;
      const blueprint = options?.formatsById?.get(item.id);
      if (isHookOpenerEligible(item, blueprint)) {
        eligibleIndices.push(i);
      }
    }
    if (eligibleIndices.length === 0) continue;

    const target = Math.round(eligibleIndices.length * HOOK_OPENER_TARGET_RATE);
    if (target <= 0) continue;

    const chosenIndices = new Set<number>();
    for (const idx of shuffleWithRand(eligibleIndices, rand)) {
      if (chosenIndices.size >= target) break;
      if (chosenIndices.has(idx - 1) || chosenIndices.has(idx + 1)) continue;
      chosenIndices.add(idx);
    }
    for (const idx of chosenIndices) {
      selectedIds.add(channelItems[idx]!.id);
    }
  }

  // Step 2: assign unique openers in chronological order across the month.
  const usedGlobal = new Set<string>();
  const lastCategoryByChannel = new Map<
    CmoPostFormatChannel,
    CmoHookOpenerCategory
  >();

  for (const item of ordered) {
    if (!selectedIds.has(item.id)) continue;
    const channel = normalizeChannel(item.channel);
    if (channel !== "x" && channel !== "linkedin") continue;
    const approach = normalizeApproach(item.approach);

    const eligibleOpeners = CMO_HOOK_OPENERS.filter(
      (opener) =>
        !usedGlobal.has(opener.id) &&
        opener.channels.includes(channel) &&
        voiceAllowed(opener, voiceProfile) &&
        !(approach === "social-proof" && opener.category === "opinions"),
    );
    if (eligibleOpeners.length === 0) continue;

    const lastCat = lastCategoryByChannel.get(channel);
    const variedCategory = eligibleOpeners.filter(
      (opener) => opener.category !== lastCat,
    );
    const pool = variedCategory.length > 0 ? variedCategory : eligibleOpeners;
    const picked = pool[Math.floor(rand() * pool.length)]!;

    result.set(item.id, picked);
    usedGlobal.add(picked.id);
    lastCategoryByChannel.set(channel, picked.category);
  }

  return result;
}

/** Concise one-line format directive for Step 3B calendar planning or Step 5A/5B prompts. */
/**
 * cmo-v45: recipes whose labels writers printed as the post. Every writer in
 * a 30-post test printed "You decide:" and "We handle:" verbatim.
 */
const PLAIN_RECIPES: Readonly<Record<string, string>> = {
  "fmt-086":
    "Two short blocks: what the customer decides (verified customer decisions), then what the product does for them (verified product execution). Say it in the brand's own words, never as labels like 'You decide:' or 'We handle:'.",
};

/** The blueprint as cmo-v45 asks for it: an idea to write, not labels to print. */
export function cmoPlainLabelBlueprint(
  blueprint: CmoPostFormatBlueprint,
): CmoPostFormatBlueprint {
  const recipe = PLAIN_RECIPES[blueprint.id];
  return recipe ? { ...blueprint, recipe } : blueprint;
}

export function formatBlueprintDirective(
  blueprint: CmoPostFormatBlueprint,
  options?: {
    channel?: string;
    approach?: string | null;
    hasOfferLink?: boolean;
    hookOpener?: CmoHookOpener;
  },
): string {
  const isEducational =
    options?.approach?.trim().toLowerCase() === "educational";
  const isX = options?.channel?.trim().toLowerCase() === "x";
  const parts = [
    `format ${blueprint.id} "${blueprint.name}" (${blueprint.length}, shape=${blueprint.shape})`,
    `Topic comes strictly from the piece brief; apply ONLY this structure: ${blueprint.recipe}`,
    `Ending: ${blueprint.ending}`,
  ];
  if (options?.hookOpener) {
    parts.push(
      `Opening hook: Start the post directly with "${options.hookOpener.opener}" (or its natural equivalent in the post's language) and follow immediately with the concrete point. Never repeat or stack another label after it.`,
    );
  }
  if (blueprint.category === "news_share") {
    parts.push(
      "Self-contained news rule: Assume the reader has NOT seen the story yet. State plainly WHO announced, launched, or changed WHAT in the first 1-2 lines before giving your takeaway. Keep any NEWS: or BREAKING: lead intact and put the verified source URL in firstComment.",
    );
  }
  if (isEducational && !options?.hasOfferLink) {
    parts.push(
      "Educational purity: standalone audience/industry insight with ZERO brand, product, pricing, or waitlist pitch.",
    );
  }
  if (isX && options?.hasOfferLink) {
    parts.push(
      'X link phrasing: say "link in the reply" or "reply below", NEVER "first comment".',
    );
  } else if (!options?.hasOfferLink) {
    parts.push(
      'No offer link attached: do not write "link in the reply", "reply below", or "first comment" unless citing an external URL placed in firstComment.',
    );
  }
  return parts.join(" | ");
}

type WeeklyCopy = Pick<
  CmoCalendarEntry,
  "id" | "channel" | "date" | "draft" | "claim" | "videoOf" | "status"
>;

export function weeklyFeedChannel(channel: string): boolean {
  return /^(x|linkedin|instagram)$/i.test(channel);
}

export function withinCopyWeek(date: string, other: string): boolean {
  return Math.abs(Date.parse(date) - Date.parse(other)) < 7 * 86_400_000;
}

function proofLines(text: string) {
  return text
    .replace(/https?:\/\/\S+/g, "")
    .split(/\n+|(?<=[.!?])\s+/u)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !/^(?:sign up|join|try |start |see |read more|learn more|link in |book |follow |visit |download )/i.test(
          line,
        ),
    );
}

function sameLine(a: string | undefined, b: string | undefined) {
  return (
    !!a && !!b && (a.toLowerCase() === b.toLowerCase() || similarLine(a, b))
  );
}

function sameOpening(lines: string[], prior: string[]) {
  const opening = lines[0];
  const first = prior[0];
  if (!opening || !first) return false;
  if (sameLine(opening, first)) return true;
  // A two-line setup and payoff often become a single sentence on another network.
  if (seedTokens(opening).size >= 4 && seedTokens(first).size >= 4)
    return false;
  const left = seedTokens(lines.slice(0, 2).join(" "));
  const right = seedTokens(prior.slice(0, 2).join(" "));
  const common = [...left].filter((token) => right.has(token)).length;
  return common >= 5 && common >= 0.8 * Math.min(left.size, right.size);
}

function proofTokens(line: string) {
  const tokens = seedTokens(line.replace(/\b([a-z]{4,})ing\b/gi, "$1"));
  for (const number of line.match(/\b\d+(?:\.\d+)?%?/g) ?? [])
    tokens.add(number);
  return tokens;
}

function similarLine(a: string, b: string) {
  const left = proofTokens(a);
  const right = proofTokens(b);
  return (
    (Math.min(left.size, right.size) >= 4 &&
      seedTokenSimilarity(left, right) >= 0.68) ||
    (left.size === 3 &&
      right.size === 3 &&
      seedTokenSimilarity(left, right) === 1 &&
      /\d/.test(a))
  );
}

export function weeklyCopyProblem(
  piece: WeeklyCopy,
  others: readonly WeeklyCopy[],
): string | null {
  if (!piece.draft || !weeklyFeedChannel(piece.channel)) return null;
  const lines = proofLines(piece.draft);
  for (const earlier of others) {
    if (
      !earlier.draft ||
      earlier.status === "skipped" ||
      !weeklyFeedChannel(earlier.channel) ||
      (piece.videoOf ?? piece.id) === (earlier.videoOf ?? earlier.id) ||
      !withinCopyWeek(piece.date, earlier.date)
    )
      continue;
    const prior = proofLines(earlier.draft);
    const first = prior[0];
    const claim = piece.claim?.trim();
    const previous = earlier.claim?.trim();
    const repeatedClaim = sameLine(claim, previous);
    const proof = prior.find((line) =>
      lines.some((candidate) => similarLine(line, candidate)),
    );
    const repeatedHook = proof
      ? proof === first && sameLine(lines[0], first)
      : sameOpening(lines, prior);
    if (repeatedHook || repeatedClaim || proof) {
      const reason = repeatedHook
        ? "opening"
        : repeatedClaim
          ? "claim"
          : "proof";
      const example = (
        repeatedHook ? first : repeatedClaim ? previous : proof
      )?.slice(0, 125);
      return `Repeats the ${reason} from ${earlier.channel} on ${earlier.date} ("${example}"). Show a different buyer problem and a different verified example, result or workflow step. Change the opening and payoff.`;
    }
  }
  return null;
}

export function shortOpeningProblem(
  script?: string | null,
  hook?: string | null,
): string | null {
  const generic =
    /^(?:(?:hey|hi|hello|welcome|so today|today we|in this (?:video|clip)|let['’]?s (?:talk|dive|explore)|did you know|stop scrolling|here(?:['’]s| are) (?:why|how|what|three|3)|are you (?:tired|ready)|want to know|quick tip|imagine this|picture this)\b)/i;
  for (const line of [script, hook]) {
    if (!line?.trim()) continue;
    const opening = line.trim().replace(/^[^\p{L}\p{N}]+/u, "");
    if (
      /^(?:(?:the|a|an|our|your) )?(?:future of|power of|importance of|secret to|ultimate guide to|in today['’]s|in a world|discover|unlock|transform|elevate|revolutionize|introducing|meet our|watch (?:this|until)|you won['’]t believe|struggling with|have you ever)\b/i.test(
        opening,
      ) ||
      generic.test(opening) ||
      /^(?:\w+\s+){1,5}(?:needs|requires|is essential for|is important for|plays a key role in)\s+(?:an? |the )?\w+\s+(?:check|review|strategy|process|approach)\b/i.test(
        opening,
      )
    )
      return "Open on the buyer's specific mistake, cost or visible event in the first six words. Put the decision next. No greeting, abstract advice or teaser.";
  }
  return null;
}

export function memeLines(draft?: string | null): string[] {
  const lines = (draft ?? "")
    .trim()
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const [setup, payoff] = lines;
  if (
    !setup ||
    !payoff ||
    /^(?:final[ _-]*){2,}(?:v?\d+)?[.!]?$/i.test(setup) ||
    setup.length > 95 ||
    payoff.length > 95 ||
    setup.length + payoff.length > 134 ||
    setup.toLowerCase() === payoff.toLowerCase() ||
    /^https?:|^#|^(?:link in|learn more|read more|sign up)\b/i.test(payoff)
  )
    return [];
  return [setup, payoff];
}
