import type { SokoBotVersion } from "./types.js";
import { v40 } from "./v40.js";

const V29_UNNAMED_SUBJECT =
  "create, change or delegate nothing until the owner answers.";

/**
 * A subject the owner names in their own words is named, even with no Project
 * for it: the bot starts from it instead of asking which one they mean.
 */
const V42_NAMED_SUBJECT = `${V29_UNNAMED_SUBJECT} A subject the owner names in their own words ("our yoga studio", "my podcast") is not such a case, even when no Project matches: start from it (a first outline or draft for it) and ask at most one question that improves the work, such as its name, never which one they mean.`;

if (!v40.systemPrompt.includes(V29_UNNAMED_SUBJECT))
  throw new Error("v42 expects v29's rule for unnamed subjects");

/**
 * Opt-in Soko Bot candidate extending v40 with build-on-result handoffs,
 * read-only-safe Coworker decline options, lean format-respecting draft
 * closeouts and source grounding, typed tool error hints, and deterministic
 * runner stall protection. Keeps v40's default wake model without routing
 * general Soko Bot wakes to a separate wakeModel.
 */
export const v42: SokoBotVersion = {
  ...v40,
  id: "v42",
  name: "v42 · Soko Bot, reliable handoffs and grounded closeouts",
  createdAt: "2026-12-01",
  summary:
    "v40 with build-on-result handoffs, read-only-safe decline options, lean format-respecting draft closeouts and source grounding, typed tool error hints, and runner stall protection.",
  releaseNote:
    "I now carry delivered teammate results straight into next steps, offer clear options before scheduling when a Coworker is busy, keep drafts tightly grounded with clear approval next steps, and recover cleanly from tool errors.",
  declineOptionsV2: true,
  buildOnResult: true,
  leanCloseoutAndGrounding: true,
  typedToolErrors: true,
  stallDetector: true,
  systemPrompt: v40.systemPrompt.replace(
    V29_UNNAMED_SUBJECT,
    V42_NAMED_SUBJECT,
  ),
};
