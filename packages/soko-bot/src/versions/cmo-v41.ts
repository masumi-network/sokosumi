import { cmoV40 } from "./cmo-v40.js";
import type { SokoBotVersion } from "./types.js";

/** cmo-v40 whose nightly learning checks saved rules against what happened. */
export const cmoV41: SokoBotVersion = {
  ...cmoV40,
  id: "cmo-v41",
  name: "cmo-v41 · Rules that are checked",
  createdAt: "2026-12-18",
  summary:
    "Cuso's nightly learning tests each saved rule against what happened, corrects the wrong ones and records how often a rule held up. No rule is dropped for its age.",
  whatsNew: [
    "Checks each night whether what he learned from you still holds, and fixes what turned out wrong.",
    "Keeps track of which lessons have held up, so a mistaken one does not stick.",
  ],
  releaseNote:
    "Each night I now check the rules I saved against what really happened, fix the ones that turned out wrong, and keep track of which ones have held up.",
  dreamChecks: true,
};
