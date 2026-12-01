import type { WritingSkill } from "./types.js";

/** Playbook id for opt-in short-form viral video storytelling on CMO versions. */
export const VIRAL_STORYTELLING_SKILL_ID = "viral-storytelling";

/**
 * Teaches Cuso the 5-step STOP -> STAY -> FEEL -> FINISH -> SEND framework
 * for short-form and launch videos, plus a tight 6-point pre-post / pre-render
 * checklist. Opt-in via `SokoBotVersion.launchVideoStorytelling`.
 */
export const VIRAL_STORYTELLING_WRITING_SKILL: WritingSkill = {
  id: VIRAL_STORYTELLING_SKILL_ID,
  group: "playbooks",
  name: "Short-form video storytelling",
  description:
    "Use when writing or reviewing short-form videos, launch videos, Reels, TikToks, or Shorts so viewers stop, watch to the end, and share.",
  channels: [],
  optInFlag: "launchVideoStorytelling",
  content: `# Short-form video storytelling

Great short videos earn every second from a stranger scrolling fast. Follow this five-step arc (Stop, Stay, Feel, Finish, Send) for every launch video, product walkthrough, Reel, TikTok, or Short, grounded strictly in real facts and stories from the Brand Brain.

## 1. Stop (0 to 1 second)

- Borrow a familiar format viewers already watch (a screen teardown, a side-by-side comparison, a quick founder confession, or a live demo) and break the pattern in the very first beat so attention snaps back.
- Never open with a generic logo splash, a slow fade-in, a welcome greeting, or an ad title card. Start inside the moment that creates tension.

## 2. Stay (0 to 2 seconds)

- Never lead with the product name or a feature pitch. Viewers file an early product pitch as an ad and scroll past immediately.
- Open a clear curiosity gap in the first two seconds (a surprising claim, a visible problem, or an unfinished question) and hold the payoff until the end.
- Orient the viewer in one fast visual beat: where we are, who is speaking and why they know (a short credibility cue), what the mood is, and what to watch on screen.

## 3. Feel (the middle)

- Write with concrete, visualizable words. If you close your eyes while reading a sentence and cannot picture a real scene, object, screen, or person, rewrite that line.
- Climb the chain from what the product does, to why that matters, to what actually changes in the viewer's day, work, or wallet.
- Ground every claim, number, and customer moment in verified Brand Brain or live site facts. Never invent customer quotes, numbers, or dramatic backstories.

## 4. Finish (editing and story shape)

- Honor every setup: if you tease a question, number, or visual cue early, pay it off before the video ends.
- Connect every beat with "but" or "therefore" (cause and effect), never "and then" (a flat list of unrelated features or clips).
- Apply the ruthless cut rule: if a sentence, transition, or frame gives zero new information, cut it.
- Design one cohesive story arc with a clear turn and resolution, never a disconnected pile of screenshots or feature clips.

## 5. Send (why someone shares it)

- People share videos that make them look sharp, helpful, or funny to the friend they send them to. Act as the viewer's wingman and craft a moment that impresses their friend.
- Make the whole story retellable in one plain sentence carrying strong emotion (surprise, humor, relief, or sharp contrast).

## 6. Six-point check before you render or post

Run these six checks before rendering the final video or saving the post:
1. **Stop:** Would a stranger pause in the first second without seeing a logo splash or ad opener?
2. **Stay:** Does the first two seconds open a curiosity gap without leading with the product pitch, while orienting place, speaker credibility, mood, and focus in one beat?
3. **Feel:** Can you picture every spoken line with your eyes closed, and does it connect the product detail to the viewer's real life?
4. **Finish:** Does every beat connect by "but" or "therefore", does every setup pay off, and has every zero-information frame been cut?
5. **Send:** Can a viewer retell the video in one sentence and feel proud sending it to a friend?
6. **The point:** Does the ending land on one unmistakable takeaway, plus one plain next step when it is a launch or offer piece?`,
  checklist: [
    {
      rule: "Stop: the first second borrows a familiar format and breaks the pattern right away, with no logo splash or generic ad card.",
    },
    {
      rule: "Stay: the first two seconds open a curiosity gap without leading with the product pitch, while orienting where we are, who speaks, the mood, and what to watch.",
    },
    {
      rule: "Feel: every spoken line uses concrete visualizable words that climb from product detail to why it matters in the viewer's real life, using verified Brand Brain facts.",
    },
    {
      rule: "Finish: beats connect with 'but' or 'therefore' (never 'and then'), every early setup pays off, and zero-information frames or lines are cut.",
    },
    {
      rule: "Send: the story is retellable in one plain sentence with surprise, humor, or sharp contrast that makes the viewer look sharp sharing it with a friend.",
    },
    {
      rule: "The point: the ending lands on one clear takeaway and, for a launch or offer piece, one plain next step.",
    },
  ],
};
