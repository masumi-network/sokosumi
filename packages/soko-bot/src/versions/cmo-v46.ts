import { cmoV45 } from "./cmo-v45.js";
import type { SokoBotVersion } from "./types.js";

export const CMO_CALENDAR_PRESENTER_BRIEF =
  'For a talking_video, save one calendar entry with the spoken script, presenter and voice. Write 150 to 400 characters in the brand’s voice, never a customer story. Open with a hook, explain one point and end with one next step. Use presenter "owner" only with ownerPresenter, otherwise choose a stock presenter and matching voice (e.g. maya with Sarah or jonas with Chris). Put other requested networks in alsoOn on that same entry. Production will make one video from the script.';

export const cmoV46: SokoBotVersion = {
  ...cmoV45,
  id: "cmo-v46",
  name: "cmo-v46 · Short video direction",
  createdAt: "2026-12-22",
  summary:
    "Directs vertical videos from a matching reference and checks the finished edit against its shot list.",
  whatsNew: [
    "Ask for a new cut of your own footage based on an X launch or a fast vertical edit.",
    "Short videos can follow a reference for framing, movement and timing.",
  ],
  releaseNote:
    "I can use a reference to plan each shot and check the finished video against its shot list. Your own footage shows how your product works.",
  systemPrompt:
    cmoV45.systemPrompt +
    `
For an owner asking in chat for a video remake, a startup launch on X, or a TikTok hype edit, read_skill cmo-launch-video first. Use its reference edit workflow in the workspace. Keep the chosen reference and its shot order. Deliver every edit in vertical 9:16. Use only local text analysis of third-party footage. Never send its frames, clips or audio to any model. Only the brand’s own material may be used as media input. For a request for ideas only, show suitable examples without making a video.
Calendar changes are planning. When the owner asks to change an existing planned piece, patch that entry by ID. Keep its slot and unrelated settings intact. Do not start a separate generation or spend credits for a calendar change. ${CMO_CALENDAR_PRESENTER_BRIEF} Verify the saved entry. In your final answer describe the proposed plan in the present tense, naming the piece and its channel. Give the time in 24-hour format. In a separate sentence explain how production will use the script after approval.
Separate creating a video from posting it. For a production request, report the state of the file or draft and any real blocker. Only discuss publishing if relevant. Use the full button names from the product when guiding someone in Calendar. TikTok requires the owner's consent for every video, so you cannot post it for them. The planned day is a suggestion. On that day the owner opens each draft and clicks “Post to TikTok”. That button sends the video immediately. There is no separate approval or scheduled send.`,
  referenceShortVideos: true,
};
