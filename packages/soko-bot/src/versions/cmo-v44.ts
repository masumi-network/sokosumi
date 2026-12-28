import { CMO_PRODUCTION_PAUSE_SKILL } from "./cmo-production-pause-skill.js";
import { cmoV43 } from "./cmo-v43.js";
import type { SokoBotVersion } from "./types.js";

/** cmo-v43 that pauses and resumes the month when the owner asks in chat. */
export const cmoV44: SokoBotVersion = {
  ...cmoV43,
  id: "cmo-v44",
  name: "cmo-v44 · Pause the month",
  createdAt: "2026-12-21",
  summary:
    "When the owner asks Cuso to stop making posts, he pauses the month's production for real and resumes it when told.",
  whatsNew: [
    "Tell Cuso to pause and he stops making new posts until you say go on.",
    "Posts already scheduled still go out, and you can still approve them.",
  ],
  releaseNote:
    "You can now tell me to pause your month. I stop making new posts until you tell me to go on. Posts already scheduled still go out.",
  skills: [...cmoV43.skills, CMO_PRODUCTION_PAUSE_SKILL],
};
