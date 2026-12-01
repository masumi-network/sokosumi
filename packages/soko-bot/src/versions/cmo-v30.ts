import { cmoV29 } from "./cmo-v29.js";
import type { SokoBotVersion } from "./types.js";

/**
 * Opt-in Cuso candidate extending cmo-v29 with selective wakeModel routing,
 * typed tool error hints, runner stall protection, GTM channel weighting,
 * weekly metrics adaptation, Trend Radar breakout adaptation, upgraded launch
 * video storytelling, and progressive-disclosure Marketing Council debates.
 */
export const cmoV30: SokoBotVersion = {
  ...cmoV29,
  id: "cmo-v30",
  name: "cmo-v30 · Cuso, channel weighting, Trend Radar, launch video craft, and Marketing Council",
  createdAt: "2026-12-01",
  summary:
    "Cuso on cmo-v29 with buyer-aware channel weighting, weekly performance adaptation, Trend Radar breakout adaptation, upgraded launch video craft, Marketing Council advisor debates, selective wake routing on background runs, typed tool error hints, and runner stall protection.",
  whatsNew: [
    "Cuso focuses on primary networks first while keeping the rest of your channels covered.",
    "Weekly check-ins spot what worked and safely adapt winning breakout post structures.",
    "Ask the Marketing Council anytime for sharp multi-advisor takes on a tough bet.",
  ],
  releaseNote:
    "I now weight creative effort toward your primary networks, learn from weekly performance and rising format trends, craft stronger launch videos, and convene a Marketing Council when you want competing advisor takes on a big bet.",
  strongOwnerFollowUps: true,
  selectiveOwnerWakes: true,
  wakeModel: "openai/gpt-6.1-terra",
  typedToolErrors: true,
  stallDetector: true,
  gtmChannelWeighting: true,
  weeklyMetricsAdaptation: true,
  trendRadar: true,
  launchVideoStorytelling: true,
  marketingCouncil: true,
};
