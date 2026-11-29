import { cmoV27 } from "./cmo-v27.js";
import type { SokoBotVersion } from "./types.js";

/**
 * Batch 4's winners combined for Cuso (coordinator, 2026-11-29): cmo-v27
 * (cmo-v26 with the plan loop) with the E11 effort floor and the E8 stall
 * detector, and nothing else changed, to measure against cmo-v26 on one pin.
 */
export const cmoV28: SokoBotVersion = {
  ...cmoV27,
  id: "cmo-v28",
  name: "cmo-v28 · plan loop, effort floor, stall detector (test)",
  createdAt: "2026-11-29",
  summary:
    "cmo-v27 (cmo-v26 with the plan loop) plus the E11 effort floor (the owner's own chat turns never run below medium reasoning) and the E8 stall detector (repeated or alternating calls and no-progress polls get one corrective note, then a clean stop). Nothing else differs from cmo-v27.",
  effortFloor: true,
  stallDetector: true,
};
