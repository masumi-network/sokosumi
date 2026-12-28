import type { SokoBotVersion } from "./types.js";
import { v43 } from "./v43.js";
import { WEB_RESEARCH_SKILL_ID } from "./web-research-skills.js";

/** Opt-in: v43 that researches as deep as asked and pays x402 when the web fails. */
export const v44: SokoBotVersion = {
  ...v43,
  id: "v44",
  name: "v44 · Web research",
  createdAt: "2026-12-11",
  summary:
    "v43 with a web research skill: research as deep as the owner asks, and when a page fails or the web leaves a gap, find a paid x402 data source, quote it and call it, then say what it cost and what it added.",
  releaseNote:
    "When a page will not open or the web has nothing on someone, I now look the data up through a paid source instead of stopping, and I tell you what it cost and what it added. Ask me to research something properly and I plan the questions first and check each one in two sources.",
  skills: [...v43.skills, WEB_RESEARCH_SKILL_ID],
};
