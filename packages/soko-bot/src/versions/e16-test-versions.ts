import { cmoV27 } from "./cmo-v27.js";
import type { SokoBotVersion } from "./types.js";
import { v40 } from "./v40.js";

/**
 * Opt-in E16 experiment test versions for ownerbench (never defaults).
 * Control (`v39`/`cmo-v26`) and loop-only (`v40`/`cmo-v27`) stay untouched so
 * `loop + E16` (`parallelReads: true`) can be benchmarked cleanly on one pin.
 */
export const v40E16: SokoBotVersion = {
  ...v40,
  id: "v40-e16",
  name: "v40-e16 · v40 with E16 parallel reads (test)",
  createdAt: "2026-11-29",
  summary:
    "v40 with parallelReads on: batches independent read-only tool calls in one model step while keeping dependent reads, writes, and external actions sequential. Nothing else differs from v40.",
  parallelReads: true,
};

export const cmoV27E16: SokoBotVersion = {
  ...cmoV27,
  id: "cmo-v27-e16",
  name: "cmo-v27-e16 · cmo-v27 with E16 parallel reads (test)",
  createdAt: "2026-11-29",
  summary:
    "cmo-v27 with parallelReads on: batches independent read-only tool calls in one model step while keeping dependent reads, writes, and external actions sequential. Nothing else differs from cmo-v27.",
  parallelReads: true,
};
