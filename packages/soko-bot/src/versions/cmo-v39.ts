import { CMO_DAILY_WATCH_V32_SKILL } from "./cmo-v32-skills.js";
import { cmoV38 } from "./cmo-v38.js";
import {
  CMO_COMMENT_REPLIES_V39_SKILL,
  CMO_DAILY_WATCH_V39_SKILL,
} from "./cmo-v39-skills.js";
import type { SokoBotVersion } from "./types.js";

export const cmoV39: SokoBotVersion = {
  ...cmoV38,
  id: "cmo-v39",
  name: "cmo-v39 · Daily breakout reactions, ad alerts, and sharper replies",
  createdAt: "2026-12-14",
  summary:
    "Cuso spots breakout posts during daily check-ins, flags ad spend or click-cost spikes before budget burns, and writes brief human comment replies while skipping spam bots.",
  whatsNew: [
    "Daily check-ins spot standout posts and queue one timely follow-up.",
    "Ad spend, click-cost, and zero-result spikes surface in your daily report.",
    "Comment replies skip spam bots and sound brief and human with no dashes.",
  ],
  releaseNote:
    "My daily check-in now spots posts outperforming your usual baseline to queue one timely follow-up, flags unusual ad spend or click-cost spikes so you can review or pause them in Results, and keeps comment replies short and human while skipping spam bots.",
  dailySignals: true,
  skills: [
    ...cmoV38.skills.map((id) =>
      id === CMO_DAILY_WATCH_V32_SKILL ? CMO_DAILY_WATCH_V39_SKILL : id,
    ),
    CMO_COMMENT_REPLIES_V39_SKILL,
  ],
};
