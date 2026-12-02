import type { SokoBotVersion } from "./types.js";
import { v40 } from "./v40.js";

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
};
