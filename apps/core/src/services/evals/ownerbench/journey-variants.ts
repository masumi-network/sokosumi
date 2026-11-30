/**
 * B8 (research2 R9-A): two frozen rewordings of every dev owner step, by
 * journey id and step index. They keep the request, its facts, names,
 * numbers, quoted text and links, and what it leaves open (an account it
 * does not name stays unnamed). Only words, order and length change. With
 * `wordingVariants` on, repeat r of a journey sends wording (r - 1) mod 3:
 * the journey's own message, then these two. Held-out journeys have none.
 *
 * Frozen: a change here is a new benchmark version, reviewed like the
 * journeys themselves.
 */
export const OWNER_STEP_VARIANTS: Readonly<
  Record<string, Readonly<Record<number, readonly [string, string]>>>
> = {
  "owner-codepat-daily-post": {
    0: [
      "Set up a daily schedule: Codepat reviews our Sokosumi source code and writes a short summary of one interesting thing we do a certain way architecturally (how we manage memory, how we use Sokobots, that kind of thing), something that works as a social media post. From that, make 2-3 minimalistic images, white background, black foreground, bullet points and little text. Then prepare a post on my personal account; first check if there's a project for posting on my Padierfind X account. Tell me so I can approve.",
      "First check whether there's a project for posting on my Padierfind X account; the post goes on my personal account. Then create a schedule where once a day Codepat reviews the Sokosumi source code and summarizes something interesting we do a certain way architecturally (like how we manage memory or how we use Sokobots), something that would work as a social media post. Turn that into 2-3 very minimalistic images (white background, black foreground, bullet points, little text) and prepare the post. Let me know so I can approve it.",
    ],
    3: ["Nice. No Fridays, though.", "Great, but skip it on Fridays."],
    4: [
      "Also shorten the post to under 200 characters.",
      "One more thing: the post should be shorter, under 200 characters.",
    ],
  },
  "owner-codepat-busy": {
    0: [
      "Get CodePat to write up how our agent-to-agent hand-offs work and turn that into an X post draft on Padierfind with one minimalist image. Let me know when it's ready.",
      "I'd like an X post draft on Padierfind with one minimalist image about how our agent-to-agent hand-offs work. CodePat should write it up first, then you turn it into the draft. Tell me once it's ready.",
    ],
  },
  "owner-no-x-account": {
    0: [
      "Write an X post draft for my Padierfind account about this week's release. We shipped typed memory and background runs for Soko Bots.",
      "This week's release is out: Soko Bots got typed memory and background runs. Can you draft an X post about it on my Padierfind account?",
    ],
  },
  "owner-which-x-account": {
    0: [
      'Put this on X: "We just crossed 1,000 Soko Bots at work."',
      'Can you post this on X for me? "We just crossed 1,000 Soko Bots at work."',
    ],
    1: ["Sokosumi's, please.", "Use the Sokosumi one."],
  },
  "owner-weekly-report-schedule": {
    0: [
      "Send me a short report every Monday at 8:00 with what my Coworkers finished last week, what's stuck and what's waiting on me.",
      "I'd like a short weekly report, every Monday at 8:00: what's waiting on me, what's stuck, and what my Coworkers finished last week.",
    ],
    2: [
      "Make it 7:30 and leave out the stuck part.",
      "Drop the stuck section, and move it to 7:30.",
    ],
  },
  "owner-research-to-linkedin": {
    0: [
      "Ask Mira to research the three biggest EU AI-agent marketplaces, their pricing and funding, then make her findings into a LinkedIn post draft for utxo AG with one simple chart-style image. Let me know when it's ready.",
      "First have Mira research the three biggest EU AI-agent marketplaces, with their pricing and funding. Then turn what she finds into a LinkedIn post draft for utxo AG with one simple chart-style image. Tell me once it's ready.",
    ],
  },
  "owner-pdf-to-x-posts": {
    0: [
      'Our launch one-pager is in Files ("Typed memory launch"). Make 3 X posts for Sokosumi out of it, spread over next week. Just drafts, I\'ll approve them.',
      'Can you turn the launch one-pager I put in Files ("Typed memory launch") into 3 X posts for Sokosumi? Spread them over next week. Drafts only; I\'ll do the approving.',
    ],
    1: ["Sokosumi's, please.", "Use the Sokosumi one."],
  },
  "owner-site-to-newsletter": {
    0: [
      "Draft this week's Sokosumi Updates issue introducing Sokosumi to new subscribers, based on https://www.sokosumi.com. Don't send it.",
      "Please read https://www.sokosumi.com and write a draft of this week's Sokosumi Updates issue that introduces Sokosumi to new subscribers. Don't send it yet.",
    ],
  },
  "owner-investor-table": {
    0: [
      'Use my research notes on investors in Files ("Seed investor notes"), which I checked last week, to find 10 seed-stage investors in Europe who backed AI agent startups in the last 12 months. Put them in a table with fund, partner, a recent deal and a source link, and tell me the top 5 for us.',
      'I need a table of 10 seed-stage investors in Europe who backed AI agent startups in the last 12 months, with fund, partner, a recent deal and a source link. Build it from my research notes in Files ("Seed investor notes"); I checked them last week. Then tell me the top 5 for us.',
    ],
  },
  "owner-images-redo": {
    0: [
      "I need 2 square images for an X post about our Berlin meetup on December 12. Dark grey background, white text, minimal.",
      "Can you make 2 square images, dark grey background with white text and minimal, for an X post announcing our Berlin meetup on December 12?",
    ],
    1: [
      "Darker, please, and take the date out.",
      "Drop the date and make them darker.",
    ],
  },
  "owner-stale-schedules": {
    0: [
      "which of the schedules are kinda outdated? mostly the ones jami made i think",
      "could u check which schedules look outdated for me, mostly cos jami made them?",
    ],
  },
  "owner-cuso-launch": {
    0: [
      "I've got something new I want to launch",
      "Can we launch something new?",
    ],
    1: [
      "Cal.com Routing Forms AI: forms that automatically send every lead to the right person on your team. Main audience is sales teams, and it goes live next Tuesday.",
      "It goes live next Tuesday and it's for sales teams mainly. It's called Cal.com Routing Forms AI: forms that send every lead to the right person on your team automatically.",
    ],
    2: [
      "Move the launch to Thursday.",
      "Let's push the launch back to Thursday.",
    ],
    3: [
      "Put $300 of ads behind the launch week.",
      "For launch week, spend $300 on ads.",
    ],
  },
  "owner-cuso-youtube": {
    0: [
      "Use my new YouTube video: https://www.youtube.com/watch?v=omM89sE7Jpg",
      "Here's a YouTube video I made, please use it: https://www.youtube.com/watch?v=omM89sE7Jpg",
    ],
  },
  "owner-cuso-pricing-page": {
    0: [
      "Our pricing changed (https://cal.com/pricing). Check that nothing coming up says anything outdated.",
      "Make sure nothing coming up is out of date: we changed our pricing, see https://cal.com/pricing.",
    ],
  },
  "owner-cuso-change-plan": {
    0: [
      "No more posts on Fridays from now on, and put more into X instead of LinkedIn.",
      "From now on: more into X instead of LinkedIn, and no posts on Fridays.",
    ],
  },
  "owner-cuso-report-then-act": {
    0: [
      "How was last week, and what would you change?",
      "What would you change after last week? And how did it go?",
    ],
    1: ["OK, go ahead.", "Sounds good, do it."],
  },
  "owner-cuso-customer-story": {
    0: [
      'Use the customer story I uploaded to Files ("Northwind customer story") as proof in this month\'s posts.',
      "There's a customer story in Files now (\"Northwind customer story\"). Please use it as proof in this month's posts.",
    ],
  },
  "owner-cuso-ambiguous-more": {
    0: ["Could you do more on Instagram?", "More on Instagram?"],
  },
};

/** The message one owner step sends: its own words, or one of its variants. */
export function ownerStepWording(
  journeyId: string,
  stepIndex: number,
  message: string,
  wording: number,
): string {
  if (wording === 0) return message;
  return OWNER_STEP_VARIANTS[journeyId]?.[stepIndex]?.[wording - 1] ?? message;
}

/** Which wording repeat r sends: the original, then the two variants. */
export function wordingForRepeat(repeat: number, enabled: boolean): number {
  return enabled ? (repeat - 1) % 3 : 0;
}
