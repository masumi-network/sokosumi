import type { SokoBotVersion } from "./types.js";
import { v45 } from "./v45.js";

/** Opt-in: v45 whose nightly dream checks saved rules against what happened. */
export const v46: SokoBotVersion = {
  ...v45,
  id: "v46",
  name: "v46 · Rules that are checked",
  createdAt: "2026-12-18",
  summary:
    "v45 whose nightly dream tests each saved rule against what happened, corrects the wrong ones, records how often a rule held up, and drops rules nothing confirmed for a month.",
  releaseNote:
    "Each night I now check the rules I saved against what really happened, fix the ones that turned out wrong, and drop the ones that never proved useful.",
  dreamChecks: true,
};
