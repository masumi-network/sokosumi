import { cmoV27 } from "./cmo-v27.js";
import type { SokoBotVersion } from "./types.js";
import { v40 } from "./v40.js";

/**
 * Opt-in E17 experiment test versions for ownerbench (never defaults).
 * Control (`v39`/`cmo-v26`) and loop-only (`v40`/`cmo-v27`) stay untouched so
 * `loop + E17` (`deferredTools: true`) can be benchmarked cleanly on one pin.
 */
export const v40E17: SokoBotVersion = {
  ...v40,
  id: "v40-e17",
  name: "v40-e17 · v40 with E17 deferred tools (test)",
  createdAt: "2026-11-28",
  summary:
    "v40 with deferredTools on: keeps the core tool set loaded directly and defers long-tail tools behind a compact system-prompt index plus stable find_tool and call_tool wrappers with unchanged Core permissions and receipts. Nothing else differs from v40.",
  deferredTools: true,
};

export const cmoV27E17: SokoBotVersion = {
  ...cmoV27,
  id: "cmo-v27-e17",
  name: "cmo-v27-e17 · cmo-v27 with E17 deferred tools (test)",
  createdAt: "2026-11-28",
  summary:
    "cmo-v27 with deferredTools on: keeps Cuso's core tools loaded directly and defers long-tail tools (including save_strategy and save_brand_brain) behind a compact index plus stable find_tool and call_tool wrappers with unchanged Core permissions, receipts, and direct-tool onboarding parts. Nothing else differs from cmo-v27.",
  deferredTools: true,
};
