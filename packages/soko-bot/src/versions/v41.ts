import type { SokoBotVersion } from "./types.js";
import { v40 } from "./v40.js";

/**
 * Opt-in Soko Bot candidate extending v40 with selective wakeModel routing on
 * actionable owner follow-ups and complex schedules, decline options,
 * build-on-result handoffs, owner closeout hygiene, typed tool error hints, and
 * deterministic runner stall protection.
 */
export const v41: SokoBotVersion = {
  ...v40,
  id: "v41",
  name: "v41 · Soko Bot, selective wake routing and reliable handoffs",
  createdAt: "2026-12-01",
  summary:
    "v40 with selective wakeModel routing on follow-ups and complex schedules, explicit decline options, direct result handoffs, owner closeout hygiene, typed tool error hints, and runner stall protection.",
  releaseNote:
    "I now route actionable follow-ups more thoughtfully, present clear next options when delegated work fails, carry delivered results straight into next steps, and recover faster from tool errors.",
  strongOwnerFollowUps: true,
  selectiveOwnerWakes: true,
  wakeModel: "openai/gpt-6.1-terra",
  ownerCloseoutHygiene: true,
  declineOptions: true,
  buildOnResult: true,
  typedToolErrors: true,
  stallDetector: true,
};
