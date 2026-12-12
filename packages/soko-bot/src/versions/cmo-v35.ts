import { cmoV34 } from "./cmo-v34.js";
import type { SokoBotVersion } from "./types.js";

export const cmoV35: SokoBotVersion = {
  ...cmoV34,
  id: "cmo-v35",
  name: "cmo-v35 · Product ads and short videos",
  createdAt: "2026-12-11",
  summary:
    "Cuso on cmo-v34 with weekly commercial drafts and on-demand video edits.",
  whatsNew: [
    "Your plan includes weekly commercial drafts.",
    "Ask for an extra ad or a short video in chat.",
  ],
  releaseNote:
    "I make weekly video ads for you to review. You can ask for more in chat.",
  capabilities: [...(cmoV34.capabilities ?? []), "generate_edited_video"],
};
