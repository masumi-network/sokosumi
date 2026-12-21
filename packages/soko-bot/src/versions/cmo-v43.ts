import { CMO_BRAND_PICTURES_SKILL } from "./cmo-brand-pictures-skill.js";
import { cmoV42 } from "./cmo-v42.js";
import type { SokoBotVersion } from "./types.js";

/** cmo-v42 that sees pictures sent in chat and can change the brand's own. */
export const cmoV43: SokoBotVersion = {
  ...cmoV42,
  id: "cmo-v43",
  name: "cmo-v43 · Pictures from chat",
  createdAt: "2026-12-21",
  summary:
    "Cuso sees the pictures an owner sends in chat and, when asked, saves them as brand pictures, replaces or removes one, or sets the logo.",
  whatsNew: [
    "Send Cuso a picture in chat and he sees it.",
    "Ask him to use it for your posts and videos, swap an old picture or set a new logo.",
  ],
  releaseNote:
    "You can now send me pictures in chat. Ask me to use one for your posts and videos, swap out an old one, or make it your logo.",
  skills: [...cmoV42.skills, CMO_BRAND_PICTURES_SKILL],
};
