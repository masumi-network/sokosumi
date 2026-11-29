import type { SokoBotVersion } from "./types.js";
import { v40 } from "./v40.js";

/**
 * Batch 4's winners combined (coordinator, 2026-11-29): v40 (v39 with the
 * plan loop) with the E11 effort floor and the E8 stall detector, and
 * nothing else changed, to measure against v39 on one pin.
 */
export const v41: SokoBotVersion = {
  ...v40,
  id: "v41",
  name: "v41 · plan loop, effort floor, stall detector (test)",
  createdAt: "2026-11-29",
  summary:
    "v40 (v39 with the plan loop) plus the E11 effort floor (the owner's own chat turns never run below medium reasoning) and the E8 stall detector (repeated or alternating calls and no-progress polls get one corrective note, then a clean stop). Nothing else differs from v40.",
  effortFloor: true,
  stallDetector: true,
};
