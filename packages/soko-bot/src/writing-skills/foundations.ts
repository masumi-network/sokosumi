import type { WritingSkill } from "./types.js";

const EVERY_CHANNEL = [
  "linkedin",
  "x",
  "facebook",
  "instagram",
  "youtube",
  "tiktok",
  "meta_ads",
  "google_ads",
  "newsletter",
  "seo",
] as const;

/**
 * How Cuso sounds in every piece, reply and chat answer. Its checklist is
 * CMO_NATURAL_WRITING, the lines every Cuso prompt carries; the full text is
 * read on demand, and long copy reads it before writing.
 */
export const NATURAL_VOICE_WRITING_SKILL: WritingSkill = {
  id: "natural-voice",
  group: "foundations",
  name: "Natural voice",
  description:
    "Read before an article, newsletter or page, or when a draft sounds stiff: say it as an expert would, then tighten.",
  channels: [],
  content: `# Natural voice

Write the way someone who knows the subject would explain it to one person in conversation. Spoken English is the base; editing makes it tighter, never stiffer.

## Draft

- **Say it first.** How would you explain this out loud to the reader? Write that, then fix the facts and the order.
- **Simplify expressions, not just words.** "This enables you to" is "you can". "Allows for the creation of" is "lets you make". "In order to" is "to". "It is important to note that" goes.
- **Get straight to the point.** Cut warm-up openers ("In today's world", "When it comes to", "It's worth noting that"), stacked qualifiers ("really", "potentially", "arguably", "in many cases" when nothing depends on them) and transitions that only signal ("Additionally", "Moreover", "That said", "Ultimately").
- **Let sentences build.** Each one picks up from the one before: a reason, an example, a consequence. A paragraph is a line of thought, not a stack of standalone statements.
- **Vary length with the thought.** A simple point gets a short sentence; a point with a condition or a because gets a longer one. Don't give every sentence the same rhythm, and don't chop everything short to sound punchy.
- **Keep the small habits of speech.** Contractions, a shortened phrase ("Worth it."), a brief aside in brackets, a natural pause. Never slang the brand would not use.
- **No manufactured emphasis.** Not every paragraph needs a dramatic line, a clever contrast ("It's not X. It's Y.") or a profound ending. When the point is made, stop.

## Before and after

Made-up businesses, to show the change only:

> In today's fast-moving market, our platform enables you to streamline your invoicing. It's not just software. It's peace of mind.

> You can send an invoice from your phone in about a minute. If the client pays late, we remind them, so you don't have to.

An answer to the owner:

> Great question! It's worth noting that, based on the data, LinkedIn has potentially been performing better overall.

> LinkedIn did better this month. Three of your four best posts were there, and all three were customer stories.

## Sound like them

When the Brand Brain has voice examples (\`brandBrain.voice.examples\`) or you have the owner's own writing (their posts, emails or messages), hold the draft against them: their words for things, their sentence length, how formal they are. Flag each expression they would not use and say it their way. Without samples, write plainly and add nothing for effect.

## Longer copy

For an article, a newsletter issue or a landing page, outline the sections first. Then write one section at a time with the earlier ones in view, so each opens from where the last one ended and the whole piece reads as one line of thought. Don't restart each section with a new hook or close each with a summary.

## Check it in your head

No extra drafts to send; do both before you save.

1. Write a shorter version that keeps every useful idea. Compare it with the draft and keep the better one.
2. Name the intended reader ("a bakery owner who has never run ads") and read it as them. Where the wording goes stiff or the meaning gets lost, rewrite that line.`,
  checklist: [
    {
      rule: 'Write it the way someone who knows the subject would say it to one reader, then tighten it. Lead with the answer or a concrete detail. Plain expressions: "you can", not "this enables you to".',
    },
    {
      rule: "For brand copy, match the words and rhythm of the brand's voice examples or the owner's writing; replace any phrase they would not say.",
      voice: true,
    },
    {
      rule: "Let each sentence follow from the last. Vary length with the thought, not every line short. Contractions and a brief aside are fine.",
    },
    {
      rule: "Cut warm-up openers, stacked qualifiers, filler transitions, stock praise, forced enthusiasm, canned contrasts, automatic lists of three, and closing questions, recaps or profound lines that add nothing. Never invent experience, familiarity or opinions.",
    },
    {
      rule: "Use commas, periods or a simpler sentence, not em dashes, en dashes or spaced hyphens, as pauses. Keep ordinary hyphenated words, names, links and verbatim quotes intact.",
    },
    {
      rule: "Read it back as the reader: keep a shorter version that loses no useful idea, fix what reads stiff, and ground or cut any line that could fit any brand.",
    },
  ],
};

export const FOUNDATION_WRITING_SKILLS: readonly WritingSkill[] = [
  {
    id: "brand-voice",
    group: "foundations",
    name: "Brand voice",
    description:
      "Read before every piece: how the Brand Brain's voice and a network's skill work together.",
    channels: EVERY_CHANNEL,
    content: `# Brand voice

Every piece has two teachers. The network's skill decides the shape: where the hook goes, how long it runs, where the link sits. The brand's voice decides the words: how formal, how warm, how funny, which words they use and which they never would. When the two pull apart, keep the network's shape and the brand's words.

The voice is in the Brand Brain (\`brandBrain.voice\`):

- **tone**: three words and at most one sentence. Hold every line against them.
- **do** and **dont**: rules the owner agreed to. A don't is never broken, even when a network skill suggests it (a brand that says "no emoji" gets none on Instagram either).
- **examples**: real lines from their site or posts. These are the best guide you have. Match their sentence length, their warmth, their words for things.

## How to sound like them

- Use their words for their product and their customers. If they say "clients", never write "customers"; if they say "the app", never "our platform".
- Match their sentence length. A brand that writes in short punchy lines gets short punchy lines on LinkedIn too.
- Match their person. "We" brands stay "we"; a founder who writes as "I" stays "I".
- Keep their level of formality in every language. Use the formal or informal "you" the way their site does.
- Facts only from the Brand Brain: a price as the offers list it, a result only when it is in their proof. Never invent a number, a customer or a quote.

## The examples in the network skills

The network skills show example posts for other, made-up businesses. They show structure only: how long, where the line breaks go, how the hook and the ending work. Never copy their tone, their jokes or their phrases into this brand's posts.

## A piece is in the voice when

- the owner could post it without changing a word;
- a regular reader would know who wrote it without the logo;
- it says something only this business could say, not something every business in the category could.`,
    checklist: [
      {
        rule: "It sounds like the brand's voice examples: the same tone, sentence length and words for things.",
        voice: true,
      },
      { rule: "It breaks none of the voice's don't rules.", voice: true },
      {
        rule: "It states no number, price, customer or quote that the brand facts do not hold.",
      },
      {
        rule: "It names at least one thing only this business has: its product, plan or feature by name, its price, its place, a customer or a number of its own.",
      },
    ],
  },
  {
    id: "post-formatting",
    group: "foundations",
    name: "Post formatting",
    description:
      "Read before any social post or ad: how plain text looks on a phone, and how to lay it out.",
    channels: [
      "linkedin",
      "x",
      "facebook",
      "instagram",
      "youtube",
      "tiktok",
      "meta_ads",
    ],
    content: `# Post formatting

Social posts and ads are plain text, read on a phone, in a feed full of other posts. The layout is half of whether anyone reads them.

## Plain text only

Markdown does not render on any network. \`**bold**\`, \`# headings\`, \`[label](url)\` links and \`code\` show up as raw symbols. Never use fake bold or italic letters (𝗯𝗼𝗹𝗱, 𝘪𝘵𝘢𝘭𝘪𝘤) either: screen readers spell them out letter by letter and search cannot find them.

## Lines and paragraphs

- One idea per paragraph, one or two sentences long.
- A blank line between paragraphs. On a phone, a paragraph of more than three lines looks like a wall and people scroll past it.
- The first line stands alone. Never put the hook and the second thought in the same paragraph.
- Short lines are fine; single words on their own line are not a style, they are noise.

## Lists

A list is plain lines that start with "-" or a number and a full stop ("1."), one item per line, with no blank lines between items. Three to five items. Each item is short enough to read at a glance.

Use a list when the content is a list (steps, reasons, options). Never turn a story into bullet points.

## Emoji

Follow the voice. When the brand uses emoji, at most one or two per post, where they add meaning (a ✅ beside done steps), never one at the start of every line and never a row of them. When the voice says nothing, use none on LinkedIn and X, and at most one on Instagram and Facebook.

## Hashtags

At the very end, on their own line, never inside a sentence. Each network's skill says how many. A tag names a topic people follow (#bookkeeping), never a slogan (#BestBakeryEver).

## Links

Each network's skill says where the link goes. Most networks show posts with a link in the body to fewer people, so the link goes in firstComment and the post says where to find it ("Link in the first comment.").

## Example layout

A made-up bookkeeping app, showing the shape only:

\`\`\`
Most freelancers lose two days a year to receipts.

We timed it with 40 of our users. The slow part is never the typing. It is finding the receipt.

Three things that fixed it for them:
- Snap the receipt the moment you pay
- One folder per month, nothing else
- Match them to the bank feed every Friday

Which one would you start with?
\`\`\``,
    checklist: [
      {
        rule: "Plain text: no Markdown symbols and no fake bold or italic letters.",
        counted: true,
      },
      {
        rule: "Short paragraphs of one or two sentences with a blank line between them; no paragraph longer than three phone lines.",
      },
      { rule: "The first line stands on its own." },
      {
        rule: "Lists are plain '-' or numbered lines, three to five items, only where the content is a list.",
      },
      { rule: "Hashtags, if any, sit on their own line at the end." },
    ],
  },
  {
    id: "hooks-and-endings",
    group: "foundations",
    name: "Hooks and endings",
    description:
      "Read before any social post or ad: how to open so people stop, and how to close so they act.",
    // A newsletter's subject, opening and one link, a search piece's fields
    // and a Google ad's headlines and descriptions are shaped by their own skills.
    channels: EVERY_CHANNEL.filter(
      (channel) =>
        channel !== "seo" &&
        channel !== "newsletter" &&
        channel !== "google_ads",
    ),
    content: `# Hooks and endings

People decide in the first line whether to read on. Most feeds show only that line, or two, before "see more". The ending decides whether they do anything.

## The first line

Lead with the point. The first line is the reason to read, not a warm-up.

Openings that work:

- **A specific claim**: "Our slowest month made us the most money."
- **A number with meaning**: "We answered 1,200 support emails last year. 300 asked the same question."
- **A question the reader has**: "How much should a first website cost?"
- **A small story, mid-scene**: "The customer walked in with a cake drawn on a napkin."
- **A mistake or a reversal**: "We stopped offering free delivery. Orders went up."

Openings that lose people:

- A preamble: "In today's world...", "I've been thinking a lot about...", "Exciting news!"
- A label instead of a point: "Monday tip:", "Thread:", "New blog post:"
- Questions nobody asks ("Ever wondered about the history of invoicing?")
- Bait: "You won't believe...", "Nobody talks about this...", "Stop scrolling."

Name the topic in the first ten words: X, LinkedIn and Instagram show posts to people who follow that topic, and search reads the opening first.

## The middle

Deliver what the hook promised, quickly. One idea, the detail that makes it believable (a number, a name, a moment), and nothing else. Cut every sentence that the post works without.

## The ending

End with one thing for the reader to do or think:

- a question they can answer from their own experience ("What did your first client pay you?");
- a clear takeaway in one line;
- one plain call to action for the funnel stage: follow, save, reply, visit, book. Name the action and what they get ("Book a tasting in the link in the first comment.").

Never end on "Agree?", "Thoughts?" or "Let me know in the comments!": those are bait, and networks show bait to fewer people. Never stack several calls to action.

## Before you save

Read only the first line. Would a stranger in the right audience stop for it? If not, rewrite it before anything else.`,
    checklist: [
      {
        rule: "The first line leads with the point (a claim, a number, a real question or a moment), with no preamble or label.",
      },
      {
        rule: "No bait ('You won't believe', 'Agree?', 'Thoughts?').",
        counted: true,
      },
      {
        rule: "It ends with a single question, takeaway or call to action.",
      },
    ],
  },
  NATURAL_VOICE_WRITING_SKILL,
];
