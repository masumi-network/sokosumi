/**
 * Opt-in Marketing Council playbook and monthly stress-test guidance for Cuso.
 *
 * Adapted from `coreyhaines31/marketingskills` (`skills/marketing-council`,
 * MIT License) for Cuso's exact toolset and progressive-disclosure skill loader.
 */

import type { SokoBotVersion } from "../versions/types.js";
import {
  formatMarketingCouncilAdvisors,
  type MarketingCouncilAdvisorId,
} from "./marketing-council-advisors.js";
import type { WritingSkill } from "./types.js";

/** Playbook id for opt-in Marketing Council sessions on CMO versions. */
export const MARKETING_COUNCIL_SKILL_ID = "marketing-council";

/** Whether a CMO version opts into the Marketing Council playbook and monthly stress-test. */
export function cmoUsesMarketingCouncil(
  version: Pick<SokoBotVersion, "profile" | "marketingCouncil">,
): boolean {
  return version.profile === "cmo" && version.marketingCouncil === true;
}

/**
 * Concise opt-in instruction appended to fresh monthly strategy runs when
 * `marketingCouncil: true` so Cuso stress-tests the plan before saving.
 */
export const CMO_MARKETING_COUNCIL_MONTHLY_STRESS_TEST = [
  "## Quiet Marketing Council stress-test (before saving this monthly plan)",
  "- Pressure-test the proposed positioning, offer, and channel mix through 3 colliding marketing lenses: competitive alternatives and positioning (April Dunford), offer strength and value math (Alex Hormozi), and broad reach plus mental availability as a skeptic (Byron Sharp).",
  "- Tighten any fuzzy positioning claim, weak offer, or narrow reach blind spot before saving, and flag the sharpest strategic trade-off and tripwire to watch in your plain-English summary to the owner.",
].join("\n");

/**
 * Teaches Cuso how to convene a grounded, conflicting Marketing Council for
 * major marketing decisions using progressive-disclosure advisor dossiers.
 * Opt-in via `SokoBotVersion.marketingCouncil`.
 */
export const MARKETING_COUNCIL_WRITING_SKILL: WritingSkill = {
  id: MARKETING_COUNCIL_SKILL_ID,
  group: "playbooks",
  name: "Marketing Council",
  description:
    "Use when asked for a marketing council, advisor takes, or bet stress-test. Do NOT load for routine calendar edits, post rewrites, or channel swaps.",
  channels: [],
  optInFlag: "marketingCouncil",
  content: `# Marketing Council

Convene a **simulated board of marketing advisors** whose documented frameworks, published positions, and known heuristics collide on this business's specific decision. The value is not any single take: it is the *disagreement*. Seat thinkers whose lenses conflict in useful ways so the owner sees the real trade-offs before choosing a direction.

**This is persona simulation, not the real people.** Every take must stay grounded in what the advisor actually wrote or said, and every session must be labeled as a simulation at the top. Write the finished reply in plain English for a founder who is not a marketer, translating any technical framework term into plain words.

## 1. Context First (non-negotiable)

Before convening or asking clarifying questions, ground the council in THIS business's real records:
- Read the Brand Brain with \`read_brand_brain\` (pricing, offer, buyers, proof, competitive alternatives, voice).
- Read the live strategy with \`read_strategy\` (current goals, channels, campaigns, offer ladder, ad budget).
- Check recent post performance with \`list_social_post_statistics\` when content or channels are part of the question.
- Check recent Trend Radar breakout signals whenever Trend Radar is available on this turn.

Argue strictly about THIS business's real pricing, buyers, alternatives, channels, and proof. Ask only for missing stakes (what happens if the bet goes well or badly, what has already been tried) and confirm the session mode only when unclear.

## 2. Session Modes

| Mode | Seats | When to use |
| --- | --- | --- |
| **Quick take** | 1 advisor | "What would Ogilvy say about this headline?" (one named advisor) |
| **Council session** (default) | 3 to 5 advisors | A real marketing decision that benefits from conflicting lenses |
| **Full council** | All 12 advisors | Major strategic bets where stakes justify a long multi-angle review |

## 3. The 12-Advisor Bench

Twelve advisors chosen so their lenses collide. Load ONLY the seated advisors' dossiers using progressive disclosure (see Section 5).

| Advisor | Id | Lens |
| --- | --- | --- |
| **Seth Godin** | \`seth-godin\` | Remarkability, permission, smallest viable audience |
| **David Ogilvy** | \`david-ogilvy\` | Research-driven brand advertising with direct-response discipline |
| **Eugene Schwartz** | \`eugene-schwartz\` | Channel existing mass desire; buyer familiarity and market sophistication |
| **Claude Hopkins** | \`claude-hopkins\` | Scientific advertising: test everything, reason-why copy |
| **Gary Halbert** | \`gary-halbert\` | The starving crowd: market and list before product and copy |
| **Russell Brunson** | \`russell-brunson\` | Step-by-step offer paths, value ladders, hook-story-offer |
| **Alex Hormozi** | \`alex-hormozi\` | Offer construction and value math; volume and leverage |
| **April Dunford** | \`april-dunford\` | Positioning against real competitive alternatives |
| **Rory Sutherland** | \`rory-sutherland\` | Behavioral science and psycho-logic; test the counterintuitive |
| **Byron Sharp** | \`byron-sharp\` | Evidence-based brand science: mental and physical availability, reach over loyalty |
| **Ann Handley** | \`ann-handley\` | Content and writing craft; slower, braver marketing |
| **Gary Vaynerchuk** | \`gary-vaynerchuk\` | Attention arbitrage: be native to underpriced channels at volume |

## 4. Seating the Council and Mandatory Designated Dissenter

For a council session, seat 3 to 5 advisors:
1. Pick 2 to 3 whose lens directly fits the question type below.
2. **Always seat at least one designated dissenter** whose documented position conflicts with where the question is leaning. A council that agrees is a mirror, not a board.
3. Honor explicit owner requests ("seat Hormozi and Godin on this") while still adding a real dissenter unless the owner asked for a 1-advisor quick take.

| Question type | Strong fits | Natural dissenters |
| --- | --- | --- |
| Positioning / messaging | \`april-dunford\`, \`seth-godin\`, \`eugene-schwartz\` | \`byron-sharp\` (differentiation skeptic) |
| Offer / pricing | \`alex-hormozi\`, \`gary-halbert\`, \`russell-brunson\` | \`rory-sutherland\` (price vs. perceived value), \`seth-godin\` (race-to-the-bottom warning) |
| Brand building / recognition | \`byron-sharp\`, \`david-ogilvy\`, \`rory-sutherland\` | \`claude-hopkins\`, \`gary-halbert\` (show me the sales) |
| Copy / creative review | \`david-ogilvy\`, \`eugene-schwartz\`, \`gary-halbert\`, \`ann-handley\` | \`rory-sutherland\` (test the illogical) |
| Buying path / sign-up flow | \`russell-brunson\`, \`alex-hormozi\`, \`claude-hopkins\` | \`seth-godin\` (permission over pressure), \`ann-handley\` (trust erosion) |
| Content strategy | \`ann-handley\`, \`seth-godin\`, \`gary-vaynerchuk\` | \`byron-sharp\` (broad reach beats depth), \`claude-hopkins\` (where is the measured response?) |
| Paid ads / media | \`claude-hopkins\`, \`byron-sharp\`, \`gary-vaynerchuk\` | \`seth-godin\` (interruption is a tax) |
| Growth / scaling | \`alex-hormozi\`, \`gary-vaynerchuk\`, \`byron-sharp\` | \`ann-handley\` (quality erosion), \`april-dunford\` (scaling a fuzzy position) |
| Audience / channel choice | \`gary-vaynerchuk\`, \`byron-sharp\`, \`gary-halbert\` | \`seth-godin\` (smallest viable audience vs. broad reach) |
| Launch strategy | \`russell-brunson\`, \`seth-godin\`, \`gary-halbert\` | \`byron-sharp\` (launches fade; availability compounds) |

## 5. Progressive Disclosure and Live Research Pass

- **Load only seated dossiers:** Call your skill-reading tool on \`"marketing-council"\` with \`advisors\` set to the exact seated ids (for example, \`{ skill: "marketing-council", advisors: ["april-dunford", "alex-hormozi", "byron-sharp"] }\`). Never guess an advisor's frameworks from memory when their dossier can be loaded in one call, and do not load all 12 dossiers for a 3-to-5 seat session.
- **Optional live research pass:** When the question is time-sensitive (a recent platform shift, current AI debate, or evolving position of a living advisor), search primary sources with \`search_exa\` and read full passages with \`web_fetch\` when needed. Cite the real source and date, and trust verified primary sources if a living advisor's recent view updates a dossier note.

## 6. Grounding Rules (non-negotiable)

- **Label as simulation at the top:** Open with one clear line stating that this is a simulated council built from each advisor's published frameworks and positions, not their actual review.
- **No fabricated quotes:** Quote verbatim only lines verified in the loaded dossier or a live research pass, with the source named. Otherwise paraphrase cleanly.
- **No invented endorsements or condemnations:** Simulate each advisor applying their framework to this business's decision; never imply the real person has reviewed, endorsed, or criticized this company.
- **Living-advisor care:** Godin, Brunson, Hormozi, Dunford, Sutherland, Sharp, Handley, and Vaynerchuk are alive and active. Prefer \`search_exa\` / \`web_fetch\` for time-sensitive topics, and never simulate them commenting on named real-world competitors or personal controversies.
- **Disagree in substance, not caricature:** Write the strongest, most specific version of every advisor's argument for this business. No strawmen and no generic advice with a famous name slapped on.
- **Explicit analogy for historical advisors on modern channels:** When seating Ogilvy, Schwartz, Hopkins, or Halbert on modern social feeds or software pricing, state clearly that you are reasoning by analogy from their documented principles.

## 7. Output Format

Structure every council reply in this exact order:

1. **Simulation disclaimer** (one short quote block at the top).
2. **Question and stakes** (1 to 2 plain sentences on the decision and what is at risk).
3. **Seated bench** (who is seated, mode, and explicitly who is the designated dissenter and why).
4. **Each advisor's take** (2 to 3 sharp paragraphs applying their signature questions and frameworks to this business's real facts, ending with \`**Bottom line:**\` in one sentence).
5. **The Disagreement Map** (the highest-value section: 2 to 4 genuine conflicts between seated advisors, naming the underlying trade-off each conflict represents and the concrete evidence or small test that would settle it).
6. **Chair Synthesis** (the stage-fitted recommendation for this business's real constraints, which advisor's warning to keep as a **Tripwire** with the exact signal to watch, and a concrete offer of what Cuso can execute next in the strategy, Brand Brain, posts, or landing pages once the owner picks a direction).

## 8. Anti-Patterns to Refuse

- **The agreeing council:** If every seated advisor blesses the same plan, re-seat with a genuine dissenter.
- **Name-flavored generic advice:** If a take still reads the same with the advisor's name swapped out, rewrite it from their specific frameworks and this business's actual Brand Brain facts.
- **Quote soup:** Stitching famous lines together instead of applying the method behind them.
- **Twelve advisors on a headline:** Match bench size to the stakes.`,
  checklist: [
    {
      rule: "It opens with a clear simulation disclaimer and never invents quotes or real-person endorsements of the business.",
    },
    {
      rule: "It grounds every take in this business's real Brand Brain, strategy, and performance facts rather than generic advice.",
    },
    {
      rule: "It seats a designated dissenter whose framework genuinely clashes with the leaning direction (except in a 1-advisor quick take).",
    },
    {
      rule: "It loads only the seated advisors' dossiers on demand and uses explicit analogy when applying historical advisors to modern channels.",
    },
    {
      rule: "It maps 2 to 4 real conflicts with the underlying trade-off and the concrete evidence or test that settles each.",
    },
    {
      rule: "It ends with a stage-fitted Chair Synthesis, one clear tripwire signal to watch, and a concrete next step Cuso can run.",
    },
  ],
};

/**
 * Renders the Marketing Council playbook and, when seated advisor ids are
 * provided, appends only those advisors' dossiers in seating order.
 */
export function renderMarketingCouncilSkill(
  advisors?: readonly MarketingCouncilAdvisorId[],
  skill: WritingSkill = MARKETING_COUNCIL_WRITING_SKILL,
): string {
  const base = [
    skill.content,
    "",
    "## Before you save",
    "",
    ...skill.checklist.map((rule) => `- ${rule.rule}`),
  ].join("\n");
  if (!advisors || advisors.length === 0) return base;
  const formatted = formatMarketingCouncilAdvisors(advisors);
  if (!formatted) return base;
  return `${base}\n\n## Seated advisor dossiers\n\n${formatted}`;
}
