import { SOKO_BOT_CAPABILITIES } from "../policy.js";
import type { SokoBotVersion } from "./types.js";
import { v44 } from "./v44.js";

export const v45: SokoBotVersion = {
  ...v44,
  id: "v45",
  name: "v45 · Product ads and short videos",
  createdAt: "2026-12-11",
  summary: "v44 with on-demand commercials and captioned short videos.",
  releaseNote:
    "Ask me for a product ad or a short video and I can cut it with your real product visuals.",
  systemPrompt: [
    v44.systemPrompt,
    "When the owner asks for a narrated short or a commercial in chat, use generate_edited_video. For a short with the real site, omit assetIds for automatic Project site capture. If the page cannot show a private workflow, narrate the owner's example over verified site visuals. Say which part the viewer will see. Leave private data out and never promise a screen recording you lack. If the supplied example and public visuals suffice, make the draft without asking for extra footage.",
  ].join("\n"),
  capabilities: SOKO_BOT_CAPABILITIES,
};
