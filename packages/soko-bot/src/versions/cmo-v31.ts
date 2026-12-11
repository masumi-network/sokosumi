import { CMO_META_ADS_SKILL } from "./cmo-meta-ads-skill.js";
import { CMO_TREND_WATCHLIST_SKILL } from "./cmo-trend-watchlist-skill.js";
import { cmoV30 } from "./cmo-v30.js";
import type { SokoBotVersion } from "./types.js";

/**
 * Opt-in Cuso candidate extending cmo-v30 with chat-driven Trend Radar
 * watchlist management (`manage_trend_watchlist` + `cmo-trend-watchlist`) and
 * Meta Ads campaign planning (`cmo-meta-ads`) paired with paused Meta campaign
 * creation in CMO.
 */
export const cmoV31: SokoBotVersion = {
  ...cmoV30,
  id: "cmo-v31",
  name: "cmo-v31 · Cuso, Trend Radar watchlist management and Meta Ads planning",
  createdAt: "2026-12-05",
  summary:
    "Cuso on cmo-v30 with chat-driven Trend Radar watchlist management and Meta Ads campaign planning that prepares Calendar ad drafts for paused Meta campaign creation.",
  whatsNew: [
    "Ask Cuso in chat to show, add, or remove accounts on your Trend Radar watchlist.",
    "Plan Facebook and Instagram ad angles with Cuso and save them straight to Calendar.",
    "Create paused Meta campaign shells from Calendar or Results before launching in Meta.",
  ],
  releaseNote:
    "You can now ask me in chat to view, add, or remove accounts on your Trend Radar watchlist, and plan Facebook and Instagram ad drafts in Calendar ready for paused Meta campaign creation.",
  trendWatchlistChat: true,
  skills: [...cmoV30.skills, CMO_TREND_WATCHLIST_SKILL, CMO_META_ADS_SKILL],
};
