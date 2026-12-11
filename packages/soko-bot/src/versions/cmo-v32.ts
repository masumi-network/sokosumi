import { cmoV31 } from "./cmo-v31.js";
import { CMO_DAILY_WATCH_V32_SKILL } from "./cmo-v32-skills.js";
import type { SokoBotVersion } from "./types.js";

/**
 * Live Cuso version extending `cmo-v31` with end-sloppified editorial post
 * craft (non-contradictory writer guide, revised X/LinkedIn/Brand Voice skills,
 * anti-checklist endings, tighter CTA/fact caps) and pre-fetched untainted
 * daily industry news reactions.
 */
export const cmoV32: SokoBotVersion = {
  ...cmoV31,
  id: "cmo-v32",
  name: "cmo-v32 · Cuso, editorial post craft and spontaneous daily industry news",
  createdAt: "2026-12-08",
  summary:
    "Cuso on cmo-v31 with sharper founder-grade editorial post craft across X, LinkedIn, and short-form channels, cleaner non-repetitive endings, and spontaneous daily industry news reactions.",
  whatsNew: [
    "Posts read sharper and more human with fresh angles instead of repetitive tips or forced links.",
    "Daily check-ins scan fresh industry news and queue timely posts with verified source links.",
    "LinkedIn and X openings focus on real buyer problems instead of generic advice.",
  ],
  releaseNote:
    "I now write sharper, less formulaic posts with cleaner endings and varied editorial angles, and my daily check-in automatically tracks fresh industry news so I can queue timely reactive posts with verified sources.",
  editorialCraft: true,
  postWriterModel: "deepseek/deepseek-v4.1-flash",
  skills: cmoV31.skills.map((id) =>
    id === "cmo-daily-watch" ? CMO_DAILY_WATCH_V32_SKILL : id,
  ),
};
