import { CMO_APPLY_CHANGES_SKILL } from "./cmo-apply-changes-skill.js";
import { CMO_READ_LINKS_SKILL } from "./cmo-read-links-skill.js";
import { cmoV25 } from "./cmo-v25.js";
import type { SokoBotVersion } from "./types.js";

/**
 * Test version (design v5): cmo-v25 whose owner's chat change reaches the
 * running month's posts at once. Nobody is hired onto it; it is rebased onto
 * cmo-v27 once that lands, for ownerbench's Cuso arm.
 */
export const cmoV28Apply: SokoBotVersion = {
  ...cmoV25,
  id: "cmo-v28-apply",
  name: "cmo-v28-apply · Cuso, changes reach the month (test)",
  createdAt: "2026-11-28",
  summary:
    "Cuso on cmo-v25 where the owner's change in chat is the approval: Core moves, cancels, rewrites or adds the month's upcoming posts, never publishing, and Cuso reports only what Core changed. He also reads a link the owner sends before asking about it.",
  skills: [...cmoV25.skills, CMO_APPLY_CHANGES_SKILL, CMO_READ_LINKS_SKILL],
};
