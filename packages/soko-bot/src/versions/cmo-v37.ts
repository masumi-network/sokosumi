import { cmoV36 } from "./cmo-v36.js";
import type { SokoBotVersion } from "./types.js";

export const cmoV37: SokoBotVersion = {
  ...cmoV36,
  id: "cmo-v37",
  name: "cmo-v37 · Buyer decisions",
  createdAt: "2026-12-13",
  summary: "Cuso shows how a buyer makes a decision in X and LinkedIn posts.",
  whatsNew: ["See examples of the choices your customers face."],
  releaseNote:
    "I use examples to show buyers when your product makes a difference.",
  singlePassSocialPosts: true,
};
