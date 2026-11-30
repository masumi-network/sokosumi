import { CMO_APPLY_CHANGES_SKILL } from "./cmo-apply-changes-skill.js";
import { CMO_READ_LINKS_SKILL } from "./cmo-read-links-skill.js";
import { cmoV26 } from "./cmo-v26.js";
import type { SokoBotVersion } from "./types.js";

/**
 * Candidate next Cuso default: cmo-v26 (skills on demand, single-step
 * strategy, playbooks, compact production, video shapes, asks before
 * strategy changes) with direct mid-month chat changes, link reading,
 * GPT-6.2 Sol owner chat and month copywriting, CMO-aware routing, chat
 * guidance, tainted direct-owner unsent post edits, deferred tool loading,
 * parallel reads, automatic result cards, and the turn completion decider.
 */
export const cmoV29: SokoBotVersion = {
  ...cmoV26,
  id: "cmo-v29",
  name: "cmo-v29 · Cuso, GPT-6.2 Sol chat and writing, mid-month changes, lean turns",
  createdAt: "2026-11-30",
  summary:
    "Cuso on cmo-v26 with direct mid-month chat changes applied to upcoming posts, link reading before asking, GPT-6.2 Sol for owner chat and month copywriting, CMO-aware routing, chat guidance, deferred tool loading, parallel reads, automatic result cards, and a completion check before replying.",
  whatsNew: [
    "Changes you ask for in chat update your upcoming posts right away.",
    "Cuso reads links you share before asking and writes stronger posts for your month.",
    "Chats run on a stronger model with faster lookups and leaner turns.",
  ],
  releaseNote:
    "Changes you ask for in chat now update your upcoming posts right away without publishing anything. I also read links you send before asking, write stronger posts for your month, and answer chats on a stronger model with faster lookups.",
  skills: [...cmoV26.skills, CMO_APPLY_CHANGES_SKILL, CMO_READ_LINKS_SKILL],
  strongModel: "openai/gpt-6.2-sol",
  strongOwnerChat: true,
  strongPostWriter: true,
  cmoRouting: true,
  taintedOwnerPostOps: true,
  cmoChatGuidance: true,
  deferredTools: true,
  parallelReads: true,
  autoResultCards: true,
  completionDecider: true,
};
