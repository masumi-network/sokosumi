import { CMO_VIDEO_REMAKE } from "./cmo-video-remake.js";
import type { SokoBotSkill } from "./skills.js";
import type { SokoBotVersion } from "./types.js";

/** Skill id for Cuso's programmatic Remotion launch and explainer videos. */
export const CMO_LAUNCH_VIDEO_SKILL = "cmo-launch-video";

/**
 * Whether a CMO version opts into the upgraded dynamic Remotion launch video
 * skill and the `viral-storytelling` playbook.
 */
export function cmoUsesLaunchVideoStorytelling(
  version: Pick<SokoBotVersion, "profile" | "launchVideoStorytelling">,
): boolean {
  return version.profile === "cmo" && version.launchVideoStorytelling === true;
}

/**
 * Opt-in upgraded `cmo-launch-video` skill content. Keeps the frozen base
 * `cmo-launch-video` skill in `cmo-skills.ts` 100% immutable for `cmo-v1..cmo-v29`.
 */
function launchVideoContent(verticalOnly: boolean): string {
  return `# Launch and explainer videos

When the owner asks in chat for a video about a launch, a feature, or how something works, build a dynamic programmatic video of the real product in your workspace with Remotion. It shows real product screens and real brand pictures, never a static slide deck and never an invented mock UI. generate_video stays for a short animated mood shot. Never run this inside a production run: there Core makes the media.

## 1. Story first (before writing code)

- Read the \`viral-storytelling\` playbook and \`brand-voice\` first, then read the Brand Brain, the owner's words, and the live product page or docs (web_fetch).
- Follow STOP -> STAY -> FEEL -> FINISH -> SEND:
  - Open in 0 to 1 second with a sharp pattern break inside the problem or live moment, never a logo splash or generic intro card.
  - Open a curiosity gap in the first 2 seconds without leading with the product pitch, and hold the payoff until the end.
  - Connect every scene with "but" or "therefore" (cause and effect), never "and then" (a flat tour of tabs).
  - Cut any beat or frame that adds zero new information.
- Write down the one sentence a viewer would retell to a friend and the single next step at the end.

## 2. Reuse Brand Brain site captures, then record live interactive flows

First check what Core already captured so you do not redo work:
- Inspect \`sitePages\` in your context and read the matching page notes with read_file to get verified product wording, prices, and existing desktop and phone screenshot file ids stored under Brand research/Site.
- Read \`designMd\` colors and fonts directly from \`brand:look\` (or \`brandLook\` in full context). Fetch \`logoUrl\` into \`video/public/\` with \`bash\` (or find a logo Drive file with list_files), and use workspace_import_file strictly for Drive \`fileId\` values from \`brandPictures\`, \`sitePages\` page-note screenshots, and owner Files.

Then capture fresh multi-page interactive product states with Playwright when a launch flow needs live clicks, tabs, modals, hover states, or scrolling:
\`\`\`bash
mkdir -p video && cd video && npm init -y >/dev/null
npm i -s remotion@4 @remotion/cli@4 react@19 react-dom@19 playwright
sudo npx -y playwright install-deps chromium >/dev/null && npx playwright install chromium >/dev/null
sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ffmpeg >/dev/null
\`\`\`
- Hide cookie bars, chat widgets, and promo popups before capturing, and wait for web fonts and images to settle.
- Capture real multi-step states (click tabs, open drawers, fill sample fields, scroll to key sections) rather than one static screenshot of the homepage.
${verticalOnly ? "- Use a mobile Playwright viewport such as 390x844 at 3x scale. Keep the product readable in the 9:16 crop." : "- Match the Playwright viewport and device scale factor to the target video format so UI text stays razor sharp: use a mobile viewport such as 390x844 at 3x scale for 1080x1920 vertical videos (Reels, TikTok, Shorts), and a crisp desktop viewport such as 1440x900 or 1920x1080 at 2x scale for 1920x1080 horizontal videos (YouTube, LinkedIn)."}
- Never draw a logo, never invent UI screens, and never leave a placeholder image; leave an asset out if you cannot capture the real one.
- Keep the \`video\` folder: in a chat turn \`node_modules\` stays for next time, while apt and Playwright system packages are set up again each turn.

## 3. Voice-over and beat-by-beat shot list

- Write the spoken script in the brand's voice using concrete, visualizable words (if you close your eyes and cannot picture a sentence, rewrite it). Climb from the product feature to why it matters in the viewer's actual day. Aim for 75 to 150 words for 30 to 60 seconds, or 35 to 75 words for a tight 15 to 30 second short.
- Call generate_voiceover with \`workspacePath\` set to \`"video/public/voice.mp3"\`.
- Use the returned \`sentences\` start timestamps and \`durationSeconds\` to write a beat-by-beat shot list before coding Remotion scenes: map each sentence to its exact start frame, end frame (at 30 fps), real visual asset or interactive UI state, camera move, and short on-screen callout. Give long sentences two distinct visual beats so no frame lingers statically.

## 4. Dynamic Remotion composition (never a static slide deck)

- Every scene must show real product screens or real brand pictures in motion; only the closing beat may sit on a clean brand background with the real logo, one clear takeaway, and the next step or web address.
- Build deliberate kinetic motion with Remotion \`spring()\` physics and eased \`interpolate()\`:
  - Animate device or browser frames into place with crisp spring entrances, then smoothly zoom and pan onto the exact button, number, or workflow step the voice names.
  - Layer purposeful focus callouts (a clean highlight ring, cursor tap, zoomed inset card, or animated verified number from the Brand Brain) timed to the exact spoken beat.
  - Transition tightly on the beat (snappy cut, short directional slide, or quick crossfade) so scenes feel cause-and-effect rather than a slide deck.
- Add readable kinetic captions synced to the narration and respect platform safe zones: on 1080x1920 vertical video (Reels, TikTok, Shorts), keep captions, callouts, and key UI details inside the safe zone (below top 220 px, above bottom 420 px, and left of right 140 px where platform buttons sit).
${verticalOnly ? "- Use the brand colors and typography from the Brand Brain. Render at 30 fps in vertical 9:16 for every network, including X. For free edits use 1080x1920." : "- Style strictly with the brand's colors and typography from `designMd` in `brand:look` (or `brandLook`) and the Brand Brain, 30 fps, sized for the target network (1080x1920 for Reels, Shorts and TikTok; 1080x1080 for square feeds; 1920x1080 for YouTube and LinkedIn)."}
- Mount the narration with \`<Audio src={staticFile("voice.mp3")} />\`. If an owner-provided or workspace subtle music bed fits the piece, duck it around -20 dB to -24 dB beneath the voice so every spoken word stays crystal clear; skip background music when none is available.

## 5. Render, normalize loudness, and inspect frames

Render with \`npx remotion render src/index.ts Launch out/launch.mp4 --crf 23\` (a long multi-scene render goes in a background run). Normalize audio to -14 LUFS and enable web streaming faststart:
\`\`\`bash
ffmpeg -y -i out/launch.mp4 -c:v copy -af loudnorm=I=-14:TP=-1.5:LRA=11 -c:a aac -b:a 192k -movflags +faststart out/final.mp4
ffmpeg -i out/final.mp4 -af ebur128 -f null - 2>&1 | grep -E "^\\s+I:" | tail -1
\`\`\`
- Confirm integrated loudness is between -16 and -12 LUFS, check duration and file size (under 50 MB) with \`ffprobe\`, and extract rendered frames with \`ffmpeg\` across the opening hook (0 to 2 seconds), middle product moments, and ending card at the target aspect ratio.
- Run programmatic frame checks in \`bash\` (using \`ffmpeg\` or Python, since workspace_read and read_file do not render PNG images): verify exact target dimensions and aspect ratio, confirm extracted frames have non-blank pixel variance (never solid-color or frozen frames), and check caption and callout bounding boxes stay inside platform safe zones without clipped badges or cookie banners in Playwright. Re-render if any check fails.

## 6. Deliver

Call upload_file with \`workspacePath\` set to \`"video/out/final.mp4"\` and a clear filename; it returns the Drive file \`id\`. Then call create_social_post passing \`media: [{ fileId }]\` with that returned \`id\`, the post text, and \`scheduledAt\` when the owner gave a time, all in one call. Tell the owner it is waiting for their approval in their chat and Calendar, and report what the video covers, its exact length, and where it goes.

Make one video, get the owner's yes on the pacing and visual style, and only then produce more in the same style.`;
}

export const CMO_UPGRADED_LAUNCH_VIDEO_CONTENT = launchVideoContent(false);

/**
 * Applies the opt-in `launchVideoStorytelling` upgrade to `cmo-launch-video`.
 * Flag-off and non-CMO versions receive the original frozen skill untouched.
 */
export function applyLaunchVideoStorytellingSkill(
  skill: SokoBotSkill,
  version: Pick<
    SokoBotVersion,
    "profile" | "launchVideoStorytelling" | "referenceShortVideos"
  >,
): SokoBotSkill {
  if (
    !cmoUsesLaunchVideoStorytelling(version) ||
    skill.id !== CMO_LAUNCH_VIDEO_SKILL
  ) {
    return skill;
  }
  if (version.referenceShortVideos) {
    return {
      ...skill,
      description:
        "Make a launch video, an explainer or a shot-by-shot remake of an X launch, a TikTok hype edit or a creator video.",
      content: CMO_VIDEO_REMAKE + "\n\n" + launchVideoContent(true),
    };
  }
  return {
    ...skill,
    description:
      "Makes a story-driven, dynamic Remotion launch or explainer video of the real product: Brand Brain site captures, live Playwright flows, voice-over timestamps, kinetic motion, and frame checks.",
    content: CMO_UPGRADED_LAUNCH_VIDEO_CONTENT,
  };
}
