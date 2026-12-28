import { convertCentsToCredits, convertCreditsToCents } from "@sokosumi/utils";
import { getEnv } from "@/config/env";
import {
  type BotX402PersonLookup,
  x402EnabledFor,
  x402PersonLookups,
} from "@/lib/agent-catalog/bot-x402";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  botX402ChargedSince,
  enrichChargedSince,
} from "@/lib/soko-bot/meeting-research-budget";
import {
  billingOwner,
  ENRICH_CREDITS,
  enrichContactFromWeb,
  type PeopleSearchDeps,
  requireBalance,
} from "@/services/contact-suggestions.service";
import type { ContactActor } from "@/services/contacts.service";
import {
  contactProfiles,
  guestFamiliarity,
  profileLinks,
} from "@/services/soko-bot-guest-familiarity.service";
import {
  type GuestWebFinding,
  type GuestWebSearch,
  researchGuestOnWeb,
} from "@/services/soko-bot-guest-web-research.service";

/** A retried research call within this window does not pay again. */
const RESEARCH_RETRY_MS = 10 * 60 * 1_000;
const SUMMARY_CHARS = 1_500;
/** Person-lookup resources handed to the bot, so it can pay one right away. */
const LOOKUPS_SHOWN = 3;

export interface PersonResearch {
  profile: {
    name: string;
    role: string | null;
    organization: string | null;
    location: string | null;
    summary: string | null;
    links: string[];
  };
  /** How well the owner knows them, from the owner's meetings in the last year. */
  history: {
    tier: "known" | "met" | "new";
    meetings: number;
    lastMetAt: string | null;
  };
  enrich: { filled: string[]; sourceUrl: string | null; credits: number };
  web:
    | {
        activity: GuestWebFinding[];
        companyNews: GuestWebFinding[];
        credits: number;
      }
    | { skipped: string };
  creditsSpent: number;
  /**
   * The one paid x402 call this research may still make, if any, with the
   * person-lookup resources it can pay without searching the catalog first.
   */
  x402: { maxCredits: number; resources: BotX402PersonLookup[] } | null;
}

/**
 * What the stand-up brief does for a first-meeting guest, on the owner's
 * request for one person: Enrich, then their recent posts, talks and company
 * news, plus how well the owner knows them. Everything is paid within the
 * bot's research budget per brief (`meetingResearchCredits`); what is left
 * may pay one x402 call, which the bot makes itself.
 */
export async function researchPersonForOwner(
  actor: ContactActor & { sokoBotId: string },
  contactId: string,
  options: {
    now?: Date;
    search?: GuestWebSearch;
    deps?: PeopleSearchDeps;
    /** False when the turn cannot pay: no x402 offer then. */
    x402?: boolean;
  } = {},
): Promise<PersonResearch> {
  const now = options.now ?? new Date();
  const bot = await prisma.sokoBot.findUniqueOrThrow({
    where: { id: actor.sokoBotId },
    select: { meetingResearchCredits: true },
  });
  const budget = convertCreditsToCents(bot.meetingResearchCredits);
  // Research asked again within minutes shares one budget and one x402 call.
  const since = new Date(now.getTime() - RESEARCH_RETRY_MS);
  const priorX402 = await botX402ChargedSince(
    prisma,
    createNetworkScope("mainnet"),
    actor.sokoBotId,
    since,
  );
  const prior =
    (await enrichChargedSince(actor.workspaceId, since)) + priorX402.cents;
  // Enrich and both searches, up front: never a paid Enrich, then a refusal.
  await requireBalance(
    await billingOwner(actor),
    3 * ENRICH_CREDITS,
    actor.sokoBotId,
  );

  const enrich = options.deps
    ? await enrichContactFromWeb(actor, contactId, options.deps)
    : await enrichContactFromWeb(actor, contactId);
  let spent = prior + convertCreditsToCents(enrich.credits);
  // After Enrich: a company it filled in sharpens the searches.
  let web: PersonResearch["web"] = {
    skipped:
      "Not searched: the name is a single word or an address, the budget is used up, or this person was researched in the last 10 minutes (those findings are in that earlier result).",
  };
  try {
    const found = await researchGuestOnWeb(actor, contactId, {
      now,
      since,
      maxSearches: Math.min(
        2,
        Math.floor(convertCentsToCredits(budget - spent) / ENRICH_CREDITS),
      ),
      search: options.search,
    });
    if (found) {
      spent += convertCreditsToCents(found.credits);
      web = {
        activity: found.activity,
        companyNews: found.company,
        credits: found.credits,
      };
    }
  } catch (error) {
    // Enrich is paid by now: keep its result, say the searches failed.
    recordCoreWarning(
      {
        operation: "soko_bot_person_research",
        sokoBot: { id: actor.sokoBotId },
      },
      {
        message: "Soko Bot person research skipped the web searches",
        why: "The paid people searches threw after Enrich",
        fix: "Read the failure fields; the bot answers with Enrich and history.",
        details: { failure: messageSafeErrorFields(error) },
      },
    );
    web = { skipped: "The web searches failed; nothing was charged for them." };
  }

  const [familiarity, [links], contact] = await Promise.all([
    guestFamiliarity({
      workspaceId: actor.workspaceId,
      ownerUserId: actor.userId,
      contactIds: [contactId],
      now,
    }),
    contactProfiles([contactId]),
    prisma.contact.findUniqueOrThrow({
      where: { id: contactId },
      select: {
        name: true,
        role: true,
        organization: true,
        location: true,
        summary: true,
      },
    }),
  ]);
  const known = familiarity.get(contactId);
  // A question turn's x402 call has its own ceiling: never offer more.
  const left = Math.min(
    Math.floor(convertCentsToCredits(budget - spent)),
    getEnv().SOKO_BOT_UNATTENDED_MAX_HIRE_CREDITS,
  );
  const x402 =
    options.x402 !== false &&
    left > 0 &&
    priorX402.jobs === 0 &&
    (await x402EnabledFor(actor.workspaceId))
      ? {
          maxCredits: left,
          resources: await x402PersonLookups(
            createNetworkScope("mainnet"),
            LOOKUPS_SHOWN,
          ),
        }
      : null;
  return {
    profile: {
      ...contact,
      summary: contact.summary?.slice(0, SUMMARY_CHARS) ?? null,
      links: links ? profileLinks(links.channels) : [],
    },
    history: {
      tier: known?.tier ?? "new",
      meetings: known?.meetings ?? 0,
      lastMetAt: known?.lastMetAt?.toISOString() ?? null,
    },
    enrich,
    web,
    creditsSpent: convertCentsToCredits(spent - prior),
    x402,
  };
}
