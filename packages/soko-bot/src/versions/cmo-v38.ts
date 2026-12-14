import { cmoV37 } from "./cmo-v37.js";
import type { SokoBotVersion } from "./types.js";

export const cmoV38: SokoBotVersion = {
  ...cmoV37,
  id: "cmo-v38",
  name: "cmo-v38 · Brand voice",
  createdAt: "2026-12-14",
  summary:
    "Cuso writes every post in your brand voice with real details, modern memes, and weekday scheduling.",
  whatsNew: [
    "Posts sound like your business instead of a template.",
    "LinkedIn posts land on weekdays and never crowd the same day.",
    "Month ready notices wait until every post finishes review.",
  ],
  releaseNote:
    "I write your posts in your own voice, spread LinkedIn posts across weekdays, and finish checking the month before telling you it is ready.",
  singlePassSocialPosts: true,
  editorialSocialV38: true,
};
