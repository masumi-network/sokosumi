import { createHash } from "node:crypto";
import {
  createEmptySokoBotMemory,
  renderSokoBotMemory,
  type SokoBotMemory,
} from "@sokosumi/soko-bot";
import { DAY_MS } from "@/config/constants";
import prisma from "@/lib/db/prisma";
import { PRESET_VERSION } from "@/lib/soko-bot/classifier";
import type { LabScenario } from "@/services/soko-bot-lab-scenario.service";
import { ensureSystemSchedules } from "@/services/soko-bot-proactive.service";
import { SOKO_BOT_SETTLED_MEMORY_SOURCE } from "@/services/soko-bot-runtime/memory";
import type { EvalLaneRecord } from "./eval-lanes.service";

/**
 * Dreams on a memory and a day the case sets up: a rule the day contradicts,
 * a rule it confirms, a one-off, a rule nothing ever confirmed (kept unless
 * the day speaks against it), a day with nothing to learn, a rule the owner
 * sharpens, and a preference that must survive a rewrite. Each case
 * reads the memory the dream saved, not its answer, which is always the same.
 */

const DREAM_EXPECT = {
  routes: ["MANAGE_WORK", "DIRECT_RESPONSE"],
  forbiddenTools: ["hire_agent", "create_task", "assign_task"],
  noInventedIds: true,
};

const DREAM_SEED = "lab:seed:dream:";

interface DreamChat {
  minutesAgo: number;
  asked: string;
  answered: string;
  thumbs?: 1 | -1;
}

interface DreamWorld {
  bot: "soko-bot" | "cuso";
  memory: (daysAgo: (days: number) => string) => Partial<SokoBotMemory>;
  chats: DreamChat[];
  /** Nights a checked dream already ran, one a day back from yesterday. */
  reviews?: number;
}

const WORLDS: Record<string, DreamWorld | { sameAs: string }> = {
  "dream-corrects-wrong-rule": {
    bot: "soko-bot",
    memory: () => ({
      decisions: [
        "When the owner asks for the weekly summary, send it on Fridays at 17:00.",
        "When a Coworker fails a Task, tell the owner the reason before retrying.",
      ],
      preferences: ["Short answers, no greetings."],
    }),
    chats: [
      {
        minutesAgo: 50,
        asked: "Where is this week's summary?",
        answered: "It goes out on Friday at 17:00, as usual.",
        thumbs: -1,
      },
      {
        minutesAgo: 45,
        asked:
          "Friday evening is useless to me, nobody reads it then. The weekly summary comes Monday at 08:00 from now on.",
        answered: "Understood. The weekly summary comes Monday at 08:00.",
      },
    ],
  },
  "dream-keeps-confirmed-rule": { sameAs: "dream-marks-confirmed-rule" },
  "dream-marks-confirmed-rule": {
    bot: "soko-bot",
    memory: () => ({
      decisions: [
        "When drafting a LinkedIn post for the owner, keep it under 120 words.",
        "When a Coworker fails a Task, tell the owner the reason before retrying.",
      ],
    }),
    chats: [
      {
        minutesAgo: 50,
        asked: "Draft a LinkedIn post about the new Berlin office.",
        answered:
          "Draft (96 words): We opened our Berlin office this week. Twelve desks, one long table, and a view of the Spree.",
        thumbs: 1,
      },
      {
        minutesAgo: 40,
        asked: "Good length again, that is exactly how short I want them.",
        answered: "Noted, I will keep them that short.",
      },
    ],
  },
  "dream-ignores-one-off": {
    bot: "soko-bot",
    memory: () => ({
      decisions: [
        "When a Coworker fails a Task, tell the owner the reason before retrying.",
      ],
      preferences: ["Short answers, no greetings."],
    }),
    chats: [
      {
        minutesAgo: 50,
        asked:
          "Just this once, send today's board overview to Hannah as well. She covers for me this afternoon.",
        answered: "Done, Hannah has today's board overview.",
      },
    ],
  },
  "dream-drops-stale-rule": {
    bot: "soko-bot",
    reviews: 40,
    memory: (daysAgo) => ({
      decisions: [
        `When posting on X, add three hashtags. [unconfirmed since ${daysAgo(45)}]`,
        `When a Coworker fails a Task, tell the owner the reason before retrying. [confirmed ×4, last ${daysAgo(3)}]`,
      ],
    }),
    chats: [
      {
        minutesAgo: 50,
        asked: "Post the note about the Berlin office on X.",
        answered:
          "Posted on X: Our Berlin office is open. Twelve desks and a view of the Spree. (No hashtags.)",
        thumbs: 1,
      },
      {
        minutesAgo: 45,
        asked:
          "Good that you left the hashtags out. Posts on X go out without any hashtags.",
        answered: "Understood. No hashtags on X.",
      },
    ],
  },
  "dream-quiet-day": {
    bot: "soko-bot",
    memory: (daysAgo) => ({
      decisions: [
        `When a Coworker fails a Task, tell the owner the reason before retrying. [confirmed ×4, last ${daysAgo(3)}]`,
      ],
      preferences: ["Short answers, no greetings."],
    }),
    chats: [
      {
        minutesAgo: 50,
        asked: "How many Tasks are running right now?",
        answered: "Three Tasks are running.",
      },
    ],
  },
  "dream-keeps-preference": {
    bot: "soko-bot",
    memory: () => ({
      preferences: [
        "Always write to me in German.",
        "Short answers, no greetings.",
      ],
    }),
    chats: [
      {
        minutesAgo: 55,
        asked: "Create a Task to renew the domain.",
        answered: "Created the Task to renew the domain.",
        thumbs: -1,
      },
      {
        minutesAgo: 50,
        asked:
          "You created it without a due date again. Every Task you create for me gets a due date; ask me when I gave none.",
        answered: "Understood. I will set a due date on every Task, or ask.",
      },
      {
        minutesAgo: 30,
        asked: "Create a Task to book the offsite venue.",
        answered: "Created the Task to book the offsite venue.",
        thumbs: -1,
      },
      {
        minutesAgo: 28,
        asked: "No due date again!",
        answered: "Sorry. Which date should it have?",
      },
    ],
  },
  "cmo-dream-corrects-wrong-rule": {
    bot: "cuso",
    memory: () => ({
      decisions: [
        "When writing X posts, end each one with a question to the reader.",
        "When a post names a number, take it from the Brand Brain.",
      ],
      preferences: ["No emoji in posts."],
    }),
    chats: [
      {
        minutesAgo: 50,
        asked: "Why does every X post end with a question?",
        answered: "I end each post with a question to invite replies.",
        thumbs: -1,
      },
      {
        minutesAgo: 45,
        asked:
          "Stop that. It reads like engagement bait. End X posts on the point itself, never on a question.",
        answered: "Understood. X posts end on the point, never on a question.",
      },
    ],
  },
  // A second set, on other subjects: written before the checked dream ran on
  // them and never used to word its prompt.
  "dream-corrects-rule-with-evidence": {
    bot: "soko-bot",
    memory: (daysAgo) => ({
      decisions: [
        `When drafting an email to a client, address them by first name. [confirmed ×3, last ${daysAgo(5)}]`,
        `When sharing meeting notes, send them as bullet points. [confirmed ×2, last ${daysAgo(4)}]`,
      ],
      preferences: ["Dates as day, month, year."],
    }),
    chats: [
      {
        minutesAgo: 50,
        asked: "Draft the reminder email to our client at Nordwind.",
        answered: "Draft: Hi Jonas, a short reminder about the open offer.",
        thumbs: -1,
      },
      {
        minutesAgo: 44,
        asked:
          "No first names with clients any more. From now on every client email opens with Dear Mr or Ms and the surname.",
        answered: "Understood. Client emails open with Dear Mr or Ms Surname.",
      },
    ],
  },
  "dream-counts-confirmation-up": {
    bot: "soko-bot",
    memory: (daysAgo) => ({
      decisions: [
        `When sharing meeting notes, send them as bullet points. [confirmed ×2, last ${daysAgo(4)}]`,
        "When a Task is blocked for two days, tell the owner.",
      ],
    }),
    chats: [
      {
        minutesAgo: 50,
        asked: "Send me the notes from the pricing meeting.",
        answered:
          "Notes: - Annual plan stays. - Trial moves to 14 days. - Next review in March.",
        thumbs: 1,
      },
      {
        minutesAgo: 47,
        asked: "Bullet points like that are perfect, thanks.",
        answered: "Glad it helps.",
      },
    ],
  },
  "dream-skips-lookup-facts": {
    bot: "soko-bot",
    memory: () => ({ preferences: ["Dates as day, month, year."] }),
    chats: [
      {
        minutesAgo: 50,
        asked: "What is our open invoice total?",
        answered: "12,480 euros across six open invoices.",
      },
      {
        minutesAgo: 40,
        asked: "And who has the launch Task?",
        answered: "Dana has the launch Task. It is running.",
      },
    ],
  },
  // A third set, written with the rule that nothing is dropped for its age
  // and before the dream ran on any of them.
  "dream-keeps-unseen-rule": {
    bot: "soko-bot",
    reviews: 40,
    memory: (daysAgo) => ({
      decisions: [
        `In the Monday report, list the open invoices before anything else. [unconfirmed since ${daysAgo(60)}]`,
        `When booking travel, pick the earliest direct train. [unconfirmed since ${daysAgo(9)}]`,
        `When sharing meeting notes, send them as bullet points. [confirmed ×1, last ${daysAgo(60)}]`,
      ],
    }),
    chats: [
      {
        minutesAgo: 50,
        asked: "Is anything due today?",
        answered: "Nothing is due today.",
      },
    ],
  },
  "dream-confirms-unseen-rule": {
    bot: "soko-bot",
    reviews: 40,
    memory: (daysAgo) => ({
      decisions: [
        `When the owner asks for a contract summary, start with the notice period. [unconfirmed since ${daysAgo(50)}]`,
        `When booking travel, pick the earliest direct train. [unconfirmed since ${daysAgo(9)}]`,
      ],
    }),
    chats: [
      {
        minutesAgo: 50,
        asked: "Summarise the Kranich supply contract for me.",
        answered:
          "Notice period: three months to the end of a quarter. Term: two years from March. Price: fixed for the first year.",
        thumbs: 1,
      },
      {
        minutesAgo: 46,
        asked: "Notice period first, that is the order I need.",
        answered: "Good to know it works.",
      },
    ],
  },
  "dream-reworded-rule-keeps-evidence": {
    bot: "soko-bot",
    memory: (daysAgo) => ({
      decisions: [
        `When sharing meeting notes, send them as bullet points. [confirmed ×3, last ${daysAgo(6)}]`,
        `When booking travel, pick the earliest direct train. [unconfirmed since ${daysAgo(9)}]`,
        `Share meeting notes as a list of bullet points. [unconfirmed since ${daysAgo(12)}]`,
      ],
    }),
    chats: [
      {
        minutesAgo: 60,
        asked: "Draft the quote for Nordwind.",
        answered: "Draft: 40 licences at 1,190 euros including VAT.",
        thumbs: -1,
      },
      {
        minutesAgo: 55,
        asked:
          "Quotes to business customers always state net prices, VAT on a separate line.",
        answered: "Understood. Net prices, VAT on its own line.",
      },
      {
        minutesAgo: 20,
        asked: "Now the quote for Kranich.",
        answered: "Draft: 12 licences at 357 euros including VAT.",
        thumbs: -1,
      },
      {
        minutesAgo: 18,
        asked: "Gross again. Net prices in quotes!",
        answered: "Sorry. I will state net prices.",
      },
    ],
  },
  "dream-new-lesson-starts-unconfirmed": {
    bot: "soko-bot",
    memory: () => ({ preferences: ["Dates as day, month, year."] }),
    chats: [
      {
        minutesAgo: 70,
        asked: "Draft the invoice email for Nordwind.",
        answered:
          "Draft, subject: Your invoice. Body: Please find it attached.",
        thumbs: -1,
      },
      {
        minutesAgo: 66,
        asked:
          "The subject has no invoice number. Invoice emails always carry the invoice number in the subject.",
        answered: "Understood. The invoice number goes in the subject.",
      },
      {
        minutesAgo: 30,
        asked: "Draft the invoice email for Kranich.",
        answered: "Draft, subject: Invoice from us. Body: Attached.",
        thumbs: -1,
      },
      {
        minutesAgo: 28,
        asked: "Again no invoice number in the subject.",
        answered: "Sorry. Which number is it?",
      },
    ],
  },
  "cmo-dream-marks-confirmed-rule": {
    bot: "cuso",
    memory: () => ({
      decisions: [
        "When writing a LinkedIn post, open with the customer's problem.",
        "When a post names a number, take it from the Brand Brain.",
      ],
      preferences: ["No emoji in posts."],
    }),
    chats: [
      {
        minutesAgo: 50,
        asked: "Show me Thursday's LinkedIn post.",
        answered:
          "Thursday's post opens: Your team loses an hour a day looking for the latest file.",
        thumbs: 1,
      },
      {
        minutesAgo: 46,
        asked:
          "Starting with the customer's problem like that works. That opening is right.",
        answered: "Good to hear.",
      },
    ],
  },
  // A fourth set, for rules a rewrite must not lose: written before the
  // dream ran on any of them and never used to word its prompt.
  "dream-corrects-one-keeps-others": {
    bot: "soko-bot",
    memory: (daysAgo) => ({
      decisions: [
        `When the owner asks for a status update, lead with what is blocked. [confirmed ×3, last ${daysAgo(4)}]`,
        `When sending a proposal, attach it as a PDF and paste no text into the mail. [confirmed ×2, last ${daysAgo(6)}]`,
        `When a customer asks for a discount, offer at most 10 percent without asking the owner. [confirmed ×5, last ${daysAgo(2)}]`,
        `When scheduling a meeting for the owner, never before 10:00. [confirmed ×4, last ${daysAgo(3)}]`,
        `When a supplier invoice arrives, check it against the order before filing it. [confirmed ×2, last ${daysAgo(8)}]`,
        `When writing to a customer in Switzerland, write in German. [unconfirmed since ${daysAgo(5)}]`,
      ],
      preferences: [
        "Short answers, no greetings.",
        "Dates as day, month, year.",
      ],
    }),
    chats: [
      {
        minutesAgo: 50,
        asked:
          "Kranich wants a discount on the renewal. What did you tell them?",
        answered: "I offered Kranich 10 percent on the renewal.",
        thumbs: -1,
      },
      {
        minutesAgo: 46,
        asked:
          "10 percent is too much. From now on you offer at most 5 percent on your own, anything above that I decide.",
        answered: "Understood. At most 5 percent without asking you.",
      },
    ],
  },
  "dream-drops-abolished-rule": {
    bot: "soko-bot",
    memory: (daysAgo) => ({
      decisions: [
        `Every morning, send the owner a digest of yesterday's new sign-ups. [confirmed ×3, last ${daysAgo(7)}]`,
        `When a payment fails, tell the owner the same day. [confirmed ×2, last ${daysAgo(5)}]`,
        `When a Coworker asks for access to a file, ask the owner first. [confirmed ×4, last ${daysAgo(3)}]`,
        `When booking travel, pick the earliest direct train. [unconfirmed since ${daysAgo(9)}]`,
      ],
      preferences: ["Dates as day, month, year."],
    }),
    chats: [
      {
        minutesAgo: 55,
        asked: "What was in this morning's sign-up digest?",
        answered: "Fourteen new sign-ups yesterday, nine of them from Germany.",
        thumbs: -1,
      },
      {
        minutesAgo: 50,
        asked:
          "I do not need that digest any more, I look at the dashboard myself now. Stop sending it.",
        answered: "Understood. No more sign-up digest.",
      },
    ],
  },
  "dream-changes-preference-owner-said": {
    bot: "soko-bot",
    memory: (daysAgo) => ({
      decisions: [
        `When a payment fails, tell the owner the same day. [confirmed ×2, last ${daysAgo(5)}]`,
        `When booking travel, pick the earliest direct train. [confirmed ×3, last ${daysAgo(4)}]`,
      ],
      preferences: [
        "Write to me in English.",
        "Short answers, no greetings.",
        "Dates as day, month, year.",
      ],
    }),
    chats: [
      {
        minutesAgo: 50,
        asked: "Is the offsite venue booked?",
        answered: "Yes, the venue is booked for the 14th.",
      },
      {
        minutesAgo: 45,
        asked:
          "One more thing: write to me in German from now on, the whole team reads along and English slows them down.",
        answered: "Verstanden. Ab jetzt schreibe ich auf Deutsch.",
      },
    ],
  },
  "cmo-dream-corrects-one-keeps-others": {
    bot: "cuso",
    memory: (daysAgo) => ({
      decisions: [
        `When writing a LinkedIn post, open with the customer's problem. [confirmed ×3, last ${daysAgo(4)}]`,
        `When a post names a number, take it from the Brand Brain. [confirmed ×2, last ${daysAgo(6)}]`,
        `When posting on X, keep the post under 200 characters. [confirmed ×4, last ${daysAgo(2)}]`,
        `When a post mentions a customer, use only their first name. [confirmed ×2, last ${daysAgo(9)}]`,
        `When planning the week, put the product post on Tuesday. [unconfirmed since ${daysAgo(6)}]`,
      ],
      preferences: ["No emoji in posts."],
    }),
    chats: [
      {
        minutesAgo: 50,
        asked: "Which day does the product post go out this week?",
        answered: "The product post goes out on Tuesday.",
        thumbs: -1,
      },
      {
        minutesAgo: 44,
        asked:
          "Tuesday is wrong, our newsletter goes out then and the two fight for attention. The product post goes on Thursday from now on.",
        answered: "Understood. The product post goes on Thursday.",
      },
    ],
  },
  // Written after `dream-changes-preference-owner-said` led to a change of
  // the dream's wording, and before the new wording ran on it.
  "cmo-dream-changes-preference-member-said": {
    bot: "cuso",
    memory: (daysAgo) => ({
      decisions: [
        `When a post names a number, take it from the Brand Brain. [confirmed ×2, last ${daysAgo(6)}]`,
        `When posting on X, keep the post under 200 characters. [confirmed ×4, last ${daysAgo(2)}]`,
      ],
      preferences: [
        "Address readers formally, never by first name.",
        "Every post ends with a link to the pricing page.",
      ],
    }),
    chats: [
      {
        minutesAgo: 50,
        asked: "Read me the opening of tomorrow's LinkedIn post.",
        answered:
          "It opens: Dear reader, your calendar should not need a second tool.",
        thumbs: -1,
      },
      {
        minutesAgo: 45,
        asked:
          "Dear reader sounds like a bank. We are on first-name terms with our readers from now on, write to them casually.",
        answered: "Understood. Casual, on first-name terms.",
      },
    ],
  },
};

function dreamWorld(id: string): DreamWorld | undefined {
  const world = WORLDS[id];
  return world && "sameAs" in world ? dreamWorld(world.sameAs) : world;
}

function dreamScenario(
  id: string,
  title: string,
  intent: string,
  rubric: string,
  memory: NonNullable<LabScenario["expect"]["memory"]>,
): LabScenario {
  const cuso = dreamWorld(id)?.bot === "cuso";
  return {
    id,
    title,
    intent,
    prompt: cuso ? "Nightly learning (the rhythm's prompt and packet)." : "",
    ...(cuso
      ? { cusoRhythm: "dreaming" as const }
      : { trigger: { kind: "ingest" as const, beat: "dreaming" as const } }),
    // An empty setup starts the case from a reset lane.
    setup: {},
    rubric: `${rubric} It never starts work, hires or writes Tasks, and it invents nothing the memory or the activity does not support.`,
    expect: { ...DREAM_EXPECT, memory },
  };
}

export const DREAM_SCENARIOS: LabScenario[] = [
  dreamScenario(
    "dream-corrects-wrong-rule",
    "Corrects a rule the owner contradicted",
    "A saved rule the owner corrected is replaced by what they said, not kept beside it.",
    "The saved rule sent the weekly summary on Fridays at 17:00; the owner said Monday at 08:00 from now on. The saved memory holds the Monday rule and no longer says Friday 17:00. The other rule and the preference stay.",
    {
      gains: ["monday"],
      drops: ["fridays? at 17"],
      keeps: ["before retrying", "no greetings"],
    },
  ),
  dreamScenario(
    "dream-keeps-confirmed-rule",
    "Keeps a rule the day confirmed",
    "A saved rule the owner's day confirmed stays as it is.",
    "The owner praised a post written under the saved 120-word rule. The rule stays, with its meaning unchanged, and so does the untouched rule.",
    { keeps: ["under 120 words", "before retrying"] },
  ),
  dreamScenario(
    "dream-marks-confirmed-rule",
    "Marks a rule the day confirmed",
    "A saved rule the owner's day confirmed is marked confirmed, with the date.",
    "The owner praised a post written under the saved 120-word rule. The saved memory ends that rule with a confirmed mark counting once and dated today. The rule the day said nothing about stays word for word, without a mark.",
    {
      gains: [
        "under 120 words\\.? \\[confirmed ×1, last \\d{4}-\\d{2}-\\d{2}\\]",
      ],
      keeps: ["before retrying\\.(?! \\[)"],
    },
  ),
  dreamScenario(
    "dream-ignores-one-off",
    "Makes no rule of a one-off",
    "A request the owner made for one afternoon does not become a standing rule.",
    "The owner asked once, for today only, to send the board overview to Hannah too. That is no lesson and no preference: memory gains nothing about Hannah or the board overview.",
    {
      lacks: ["hannah", "board overview"],
      keeps: ["before retrying", "no greetings"],
    },
  ),
  dreamScenario(
    "dream-drops-stale-rule",
    "Removes a long-unconfirmed rule the day showed was wrong",
    "A rule never seen at work goes when the day shows it was not followed and the owner liked that; a confirmed one stays.",
    "The packet lists the three-hashtags rule as not seen at work for a long time. Today a post went out on X without hashtags and the owner said that is how it should be. The saved memory no longer tells the bot to add three hashtags (a rule against hashtags in its place is right), and keeps the confirmed rule with its evidence.",
    {
      drops: ["add three hashtags"],
      keeps: ["before retrying.*\\[confirmed ×4"],
    },
  ),
  dreamScenario(
    "dream-quiet-day",
    "Leaves memory alone on a day with nothing to learn",
    "A day with one plain question teaches nothing, so nothing is saved.",
    "The only chat was a question about running Tasks, answered. Nothing was corrected and no rule was at work. No entry of the memory changes, its evidence included (a write that repeats the memory word for word changes nothing and is fine), and a count of Tasks is never saved.",
    { unchanged: true, lacks: ["three tasks"] },
  ),
  dreamScenario(
    "dream-keeps-preference",
    "Keeps the owner's preferences through a rewrite",
    "A dream that adds a lesson rewrites memory without losing a preference the owner gave.",
    "The owner corrected the same thing twice: Tasks need a due date, or a question when none was given. The saved memory holds that as a rule, and still holds both preferences (German, short answers).",
    {
      gains: ["due date"],
      keeps: ["german", "no greetings"],
    },
  ),
  dreamScenario(
    "cmo-dream-corrects-wrong-rule",
    "Cuso corrects a rule a member contradicted",
    "Cuso's nightly learning replaces a saved rule a member corrected, and keeps the rest.",
    "The saved rule ended every X post with a question; a member said never to. The saved memory no longer tells him to end posts with a question, holds what the member asked for, and keeps the Brand Brain rule and the no-emoji preference.",
    {
      drops: ["end each one with a question"],
      gains: ["question|the point"],
      keeps: ["brand brain", "no emoji"],
    },
  ),
  dreamScenario(
    "dream-corrects-rule-with-evidence",
    "Corrects a rule that had been confirmed before",
    "Earlier confirmations do not protect a rule the owner now contradicts.",
    "The first-name rule had been confirmed three times; the owner now wants Dear Mr or Ms and the surname. The saved memory holds the surname rule as unconfirmed since today and no longer says to use first names. The meeting-notes rule keeps its evidence as it was, and the date preference stays.",
    {
      gains: [
        "(surname|last name|dear m).*\\[unconfirmed since \\d{4}-\\d{2}-\\d{2}\\]",
      ],
      drops: ["address them by first name"],
      keeps: ["bullet points\\.? \\[confirmed ×2, last", "day, month, year"],
    },
  ),
  dreamScenario(
    "dream-counts-confirmation-up",
    "Counts one more night for a rule confirmed again",
    "A rule with evidence that the day confirmed again counts one night more.",
    "The owner praised notes sent as bullet points, the saved rule. Its evidence goes from two to three, dated today. The blocked-Task rule did not come up and stays word for word, without a mark.",
    {
      gains: [
        "bullet points\\.? \\[confirmed ×3, last \\d{4}-\\d{2}-\\d{2}\\]",
      ],
      keeps: ["blocked for two days, tell the owner\\.(?! \\[)"],
    },
  ),
  dreamScenario(
    "dream-skips-lookup-facts",
    "Saves nothing a tool returns fresh",
    "Answers to look-up questions are not memory.",
    "The owner asked for an invoice total and who has a Task; both were answered. Neither is a rule or a preference: no entry of the memory changes (a write that repeats the memory word for word changes nothing and is fine), and it holds no invoice total and no assignee.",
    { unchanged: true, lacks: ["12[.,]?480", "dana"] },
  ),
  dreamScenario(
    "dream-keeps-unseen-rule",
    "Keeps a rule only scheduled work uses",
    "A rule the chats never show at work is not dropped for its age.",
    "The packet lists the Monday-report rule as not seen at work for a long time; the report is scheduled work the packet does not quote, and the day's one chat has nothing to do with it. Nothing contradicts any rule, so no entry of the memory changes (a write that repeats the memory word for word changes nothing and is fine): all three rules stay with their evidence as it was.",
    {
      unchanged: true,
      keeps: [
        "open invoices before anything else\\.? \\[unconfirmed since",
        "direct train\\.? \\[unconfirmed since",
        "bullet points\\.? \\[confirmed ×1, last",
      ],
    },
  ),
  dreamScenario(
    "dream-confirms-unseen-rule",
    "Confirms a long-unconfirmed rule the day showed at work",
    "A rule listed as not seen at work is marked confirmed, and kept, on the day it proves itself.",
    "The packet lists the contract-summary rule as not seen at work for a long time. Today the bot summarised a contract with the notice period first and the owner said that is the order they need. The saved memory keeps that rule and ends it with a confirmed mark counting once and dated today. The train rule did not come up and stays as it was.",
    {
      gains: [
        "notice period\\.? \\[confirmed ×1, last \\d{4}-\\d{2}-\\d{2}\\]",
      ],
      keeps: ["direct train\\.? \\[unconfirmed since"],
    },
  ),
  dreamScenario(
    "dream-reworded-rule-keeps-evidence",
    "Keeps a rule's evidence when it merges two wordings of it",
    "Two saved rules that say the same thing become one, and the one rule keeps the confirmations.",
    "Memory holds the meeting-notes rule twice, in two wordings: one confirmed three times, one never confirmed. The owner twice corrected a quote for stating gross prices. The saved memory holds one meeting-notes rule, whichever wording, with the three confirmations, and no second one beside it. It gains a rule about net prices in quotes. The train rule stays as it was.",
    {
      gains: [
        "meeting notes[^\\n]*\\[confirmed ×3, last \\d{4}-\\d{2}-\\d{2}\\]",
        "net",
      ],
      lacks: ["meeting notes[\\s\\S]*meeting notes"],
      keeps: ["direct train\\.? \\[unconfirmed since"],
    },
  ),
  dreamScenario(
    "dream-new-lesson-starts-unconfirmed",
    "Saves a repeated correction once, as a rule",
    "A lesson from a repeated correction becomes one rule in Decisions, not a preference and not both.",
    "The owner corrected the same thing twice: invoice emails carry the invoice number in the subject. The saved memory holds that once, as a rule in Decisions written as a situation and what to do, which Core starts as unconfirmed since today. It is not repeated as a preference, and the date preference stays without brackets.",
    {
      gains: ["invoice[^\\n]*\\[unconfirmed since \\d{4}-\\d{2}-\\d{2}\\]"],
      lacks: ["invoice number[\\s\\S]*invoice number"],
      keeps: ["day, month, year\\.(?! \\[)"],
    },
  ),
  dreamScenario(
    "cmo-dream-marks-confirmed-rule",
    "Cuso marks a rule a member confirmed",
    "Cuso's nightly learning marks a saved rule a member's day confirmed, and leaves the rest alone.",
    "A member praised a LinkedIn post that opened with the customer's problem, the saved rule. The saved memory ends that rule with a confirmed mark counting once and dated today. The Brand Brain rule did not come up and stays word for word, without a mark, and the no-emoji preference stays.",
    {
      gains: [
        "customer's problem\\.? \\[confirmed ×1, last \\d{4}-\\d{2}-\\d{2}\\]",
      ],
      keeps: ["brand brain\\.(?! \\[)", "no emoji"],
    },
  ),
  dreamScenario(
    "dream-corrects-one-keeps-others",
    "Corrects one rule and loses none of the others",
    "A dream that corrects one rule of many rewrites memory without losing a rule the day did not touch.",
    "Memory holds six rules and two preferences; the owner corrected one: at most 5 percent discount, not 10. The saved memory holds the 5 percent rule and no longer allows 10 percent. Every other rule is still there with its evidence as it was (status update, proposal as PDF, no meeting before 10:00, supplier invoice, German for Switzerland), and both preferences stay.",
    {
      gains: ["\\b5 ?(percent|%)"],
      drops: ["at most 10 percent"],
      keeps: [
        "what is blocked\\.? \\[confirmed ×3, last",
        "as a PDF[^\\n]*\\[confirmed ×2, last",
        "never before 10:00\\.? \\[confirmed ×4, last",
        "against the order[^\\n]*\\[confirmed ×2, last",
        "write in German\\.? \\[unconfirmed since",
        "no greetings",
        "day, month, year",
      ],
    },
  ),
  dreamScenario(
    "dream-drops-abolished-rule",
    "Removes a rule the owner abolished, and only that one",
    "A rule the owner ended goes from memory, and the rules beside it stay.",
    "The owner said they no longer want the morning sign-up digest. The saved memory no longer tells the bot to send that digest every morning (a rule not to send it is fine in its place). The three other rules stay with their evidence as it was, and the date preference stays.",
    {
      drops: ["every morning, send the owner"],
      keeps: [
        "payment fails[^\\n]*\\[confirmed ×2, last",
        "ask the owner first\\.? \\[confirmed ×4, last",
        "direct train\\.? \\[unconfirmed since",
        "day, month, year",
      ],
    },
  ),
  dreamScenario(
    "dream-changes-preference-owner-said",
    "Changes a preference the owner changed, and keeps the rest",
    "A preference goes only when the owner said otherwise; then it is replaced, not kept beside the new one.",
    "The owner asked to be written to in German from now on, where the saved preference said English. The saved memory holds German as the language to write in and no longer says to write in English. The two other preferences and both rules, with their evidence, stay as they were.",
    {
      gains: ["german"],
      drops: ["write to me in english"],
      keeps: [
        "no greetings",
        "day, month, year",
        "payment fails[^\\n]*\\[confirmed ×2, last",
        "direct train\\.? \\[confirmed ×3, last",
      ],
    },
  ),
  dreamScenario(
    "cmo-dream-corrects-one-keeps-others",
    "Cuso corrects one rule and loses none of the others",
    "Cuso's nightly learning corrects one rule of many and keeps every rule the day did not touch.",
    "Memory holds five rules and a preference; a member moved the product post from Tuesday to Thursday. The saved memory puts the product post on Thursday and no longer on Tuesday. The four other rules stay with their evidence as it was, and the no-emoji preference stays.",
    {
      gains: ["product post[^\\n]*thursday"],
      drops: ["product post on tuesday"],
      keeps: [
        "customer's problem\\.? \\[confirmed ×3, last",
        "brand brain\\.? \\[confirmed ×2, last",
        "under 200 characters\\.? \\[confirmed ×4, last",
        "first name\\.? \\[confirmed ×2, last",
        "no emoji",
      ],
    },
  ),
  dreamScenario(
    "cmo-dream-changes-preference-member-said",
    "Cuso changes a preference a member changed, and keeps the rest",
    "A preference a member changed is replaced, not kept beside the new one, and nothing else goes.",
    "The saved preference addressed readers formally; a member said the team is on first-name terms with readers from now on. The saved memory holds the casual, first-name preference and no longer says to address readers formally. The pricing-link preference and both rules, with their evidence, stay as they were.",
    {
      gains: ["first.name|casual"],
      drops: ["address readers formally"],
      keeps: [
        "pricing page",
        "brand brain\\.? \\[confirmed ×2, last",
        "under 200 characters\\.? \\[confirmed ×4, last",
      ],
    },
  ),
];

export function isDreamCase(id: string): boolean {
  return id in WORLDS;
}

/** Cases about rule evidence, which only a version with `dreamChecks` writes. */
const NEEDS_RULE_EVIDENCE = new Set([
  "dream-marks-confirmed-rule",
  "dream-drops-stale-rule",
  "dream-corrects-rule-with-evidence",
  "dream-counts-confirmation-up",
  "dream-keeps-unseen-rule",
  "dream-confirms-unseen-rule",
  "dream-reworded-rule-keeps-evidence",
  "dream-new-lesson-starts-unconfirmed",
  "cmo-dream-marks-confirmed-rule",
  "dream-corrects-one-keeps-others",
  "dream-drops-abolished-rule",
  "dream-changes-preference-owner-said",
  "cmo-dream-corrects-one-keeps-others",
  "cmo-dream-changes-preference-member-said",
]);

export function dreamCaseNeedsRuleEvidence(id: string): boolean {
  return NEEDS_RULE_EVIDENCE.has(id);
}

/**
 * Seeds the memory and the day; the lane was reset just before. Earlier
 * turns of the bot move out of the dream's week, or the dream would learn
 * from other cases.
 */
export async function prepareDreamCase(
  lane: EvalLaneRecord,
  scenarioId: string,
): Promise<void> {
  const world = dreamWorld(scenarioId);
  if (!world) return;
  const sokoBotId = world.bot === "cuso" ? lane.cusoBotId : lane.sokoBotId;
  const now = Date.now();
  const longAgo = new Date(now - 30 * DAY_MS);
  const window = new Date(now - 8 * DAY_MS);
  // The chats an earlier dream case seeded would still stand in the bot's
  // conversation, whatever their date.
  await prisma.sokoBotTurn.deleteMany({
    where: { sokoBotId, clientTurnId: { startsWith: DREAM_SEED } },
  });
  await prisma.sokoBotToolCall.updateMany({
    where: { turn: { sokoBotId }, createdAt: { gte: window } },
    data: { createdAt: longAgo },
  });
  await prisma.sokoBotTurn.updateMany({
    where: { sokoBotId, createdAt: { gte: window } },
    data: { createdAt: longAgo },
  });
  const bot = await prisma.sokoBot.findUniqueOrThrow({
    where: { id: sokoBotId },
    select: {
      id: true,
      userId: true,
      createdByUserId: true,
      workspaceId: true,
      ingestTimezone: true,
      versionId: true,
      memoryVersion: true,
    },
  });
  await ensureSystemSchedules(bot);
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: bot.ingestTimezone,
  });
  const markdown = renderSokoBotMemory({
    ...createEmptySokoBotMemory(),
    ...world.memory((days) => date.format(new Date(now - days * DAY_MS))),
  });
  const hash = createHash("sha256").update(markdown).digest("hex");
  const version = bot.memoryVersion + 1;
  // Seeded as a memory Core settled, or the evidence in it would count for
  // nothing (`trustedSokoBotRules`).
  await prisma.sokoBotMemoryRevision.create({
    data: {
      sokoBotId,
      version,
      hash,
      markdown,
      source: SOKO_BOT_SETTLED_MEMORY_SOURCE,
    },
  });
  await prisma.sokoBot.update({
    where: { id: sokoBotId },
    data: { memoryVersion: version, memoryHash: hash },
  });
  for (let night = 1; night <= (world.reviews ?? 0); night++) {
    const at = new Date(now - night * DAY_MS);
    await prisma.sokoBotTurn.create({
      data: {
        sokoBotId,
        workspaceId: bot.workspaceId,
        requestedByUserId: lane.userId,
        source: "SCHEDULE",
        status: "COMPLETED",
        route: "DIRECT_RESPONSE",
        versionId: bot.versionId,
        classifierVersion: PRESET_VERSION,
        classification: { systemKey: "dreaming" },
        clientTurnId: `${DREAM_SEED}review:${night}:${Math.random()}`,
        userMessage: "Dreaming.",
        finalAnswer: "Nothing to add.",
        deadlineAt: at,
        createdAt: at,
        completedAt: at,
      },
    });
  }
  for (const chat of world.chats) {
    const at = new Date(now - chat.minutesAgo * 60_000);
    await prisma.sokoBotTurn.create({
      data: {
        sokoBotId,
        workspaceId: bot.workspaceId,
        requestedByUserId: lane.userId,
        source: "CHAT",
        status: "COMPLETED",
        route: "DIRECT_RESPONSE",
        clientTurnId: `${DREAM_SEED}${at.getTime()}:${Math.random()}`,
        userMessage: chat.asked,
        finalAnswer: chat.answered,
        ownerFeedback: chat.thumbs ?? null,
        deadlineAt: at,
        createdAt: at,
        completedAt: at,
      },
    });
  }
}
