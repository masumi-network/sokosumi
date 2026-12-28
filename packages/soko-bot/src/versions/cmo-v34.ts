import { CMO_EMAIL_REPLIES_SKILL } from "./cmo-email-replies-skill.js";
import { cmoV33 } from "./cmo-v33.js";
import type { SokoBotVersion } from "./types.js";

/**
 * Opt-in Cuso version extending `cmo-v33`: when a member emails him, he
 * knows the answer leaves as an email and writes it for the inbox.
 */
export const cmoV34: SokoBotVersion = {
  ...cmoV33,
  id: "cmo-v34",
  name: "cmo-v34 · Cuso answers emails as emails",
  createdAt: "2026-12-10",
  summary:
    "Cuso on cmo-v33 who, when a member emails him, writes his answer for the inbox: standalone, plain, with app.cmo.xyz links only, and says what waits for approval in the app.",
  whatsNew: [
    "Email me and I answer in the same thread, in full, without app-only cards.",
    "Changes you ask for by email wait for your approval in the app.",
  ],
  releaseNote:
    "You can email me now: my answer comes back in the same thread, complete on its own, and anything that needs your approval waits for it in the app.",
  skills: [...cmoV33.skills, CMO_EMAIL_REPLIES_SKILL],
};
