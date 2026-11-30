import type { SokoBotVersion } from "./types.js";
import { v39 } from "./v39.js";

/**
 * Candidate next Soko Bot default: v39 (X DMs, short context with on-demand
 * reads, skills on demand, marketing playbooks, destination-aware social
 * posting) upgraded to GPT-6.2 Sol for direct owner chat, plus deferred tool
 * loading, parallel reads, automatic result cards, and the turn completion
 * decider.
 */
export const v40: SokoBotVersion = {
  ...v39,
  id: "v40",
  name: "v40 · GPT-6.2 Sol owner chat and lean tool loading",
  createdAt: "2026-11-30",
  summary:
    "v39 upgraded to GPT-6.2 Sol for direct owner chat, with deferred tool loading, parallel independent reads, automatic result cards from committed writes, and a completion check before replying.",
  releaseNote:
    "I now run direct chats on a stronger model, handle independent lookups in parallel, load only the tools each request needs, and attach result cards automatically for items I create or update.",
  strongModel: "openai/gpt-6.2-sol",
  strongOwnerChat: true,
  deferredTools: true,
  parallelReads: true,
  autoResultCards: true,
  completionDecider: true,
};
