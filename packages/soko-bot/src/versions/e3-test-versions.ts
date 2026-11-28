import { cmoV27 } from "./cmo-v27.js";
import type { SokoBotVersion } from "./types.js";
import { v40 } from "./v40.js";

/**
 * Opt-in E3 experiment test versions for ownerbench (never defaults).
 * Control (`v39`/`cmo-v26`) and loop-only (`v40`/`cmo-v27`) stay untouched so
 * `loop + E3` (`completionDecider: true`) can be benchmarked cleanly on one pin.
 */
export const v40E3: SokoBotVersion = {
  ...v40,
  id: "v40-e3",
  name: "v40-e3 · v40 with E3 completion decider (test)",
  createdAt: "2026-11-28",
  summary:
    "v40 with completionDecider on: before a foreground owner turn answers, Jev evaluates Core receipts and the plan to finish, continue once naming the open step or gap, or ask the owner. Unsettled outcomes always stay open for read-back. Nothing else differs from v40.",
  completionDecider: true,
};

export const cmoV27E3: SokoBotVersion = {
  ...cmoV27,
  id: "cmo-v27-e3",
  name: "cmo-v27-e3 · cmo-v27 with E3 completion decider (test)",
  createdAt: "2026-11-28",
  summary:
    "cmo-v27 with completionDecider on: before a foreground owner turn answers, Jev evaluates Core receipts and the plan to finish, continue once naming the open step or gap, or ask the owner. Unsettled outcomes always stay open for read-back. Nothing else differs from cmo-v27.",
  completionDecider: true,
};
