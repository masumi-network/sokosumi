import {
  CMO_NATURAL_WRITING,
  type MarketingStrategyPlan,
} from "@sokosumi/soko-bot";
import { generateText } from "ai";
import { rethrowAiGatewayFailure } from "@/lib/ai-gateway-budget";
import {
  cmoLanguageDirective,
  cmoRequestedLanguage,
} from "@/lib/cmo-strategy-language";
import { emitCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { gatewayCallUsage } from "@/lib/soko-bot/gateway-cost";
import { modelCallTelemetryFor } from "@/lib/soko-bot/model-call-roles";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import { reasoningOptions } from "@/lib/soko-bot/reasoning-effort";
import { RuntimeEventLog, runtimeEvent } from "@/lib/soko-bot/turn-loop";
import {
  EDITORIAL_GROUNDING,
  EDITORIAL_SLATE,
  FLAGSHIP_VISUALS,
  MAIN_TOPICS_RULE,
  PILLAR_MIX,
} from "../cmo-editorial-context";

/** Model used for the once-a-month strategy memo pre-pass (matches CMO_STRATEGY_STEP_MODEL). */
export const CMO_STRATEGY_MEMO_MODEL = "openai/gpt-6.2-sol";

const OWNER_LEFT_OUT_RE = /^\s*owner:/i;

/** Minimum remaining step budget (ms) required before starting the 2-call memo pre-pass. */
export const CMO_STRATEGY_MEMO_MIN_BUDGET_MS = 140_000;
/** Per-stage timeout ceiling for Stage 1 (Strategist) and Stage 2 (Critic). */
const MEMO_STAGE_TIMEOUT_MS = 55_000;
const MEMO_EFFORT = "medium";
/** Budget floor (ms) required to run the Stage 2 Critic pass after Stage 1 finishes. */
const CRITIC_MIN_REMAINING_MS = 95_000;

export interface CmoOwnerDirectives {
  /** Human-readable hard constraints extracted from the prior approved strategy. */
  bullets: string[];
  /** Owner-excluded social networks that MUST stay in leftOut and out of channels/funnel. */
  ownerLeftOut: Array<{ channel: string; why: string }>;
}

/**
 * Extracts explicit owner-locked constraints (channel exclusions prefixed with
 * "Owner:", owner-set ad budget, owner-set pace/cadence) from a prior strategy
 * so a from-scratch regeneration never silently overrides what the owner chose.
 */
export function extractCmoOwnerDirectives(
  prior: MarketingStrategyPlan | null | undefined,
): CmoOwnerDirectives {
  if (!prior) return { bullets: [], ownerLeftOut: [] };
  const bullets: string[] = [];
  const activeChannels = new Set(
    (prior.channels ?? []).map((item) => item.channel.toLowerCase()),
  );
  const ownerLeftOut = (prior.leftOut ?? [])
    .filter(
      (item) =>
        OWNER_LEFT_OUT_RE.test(item.why) &&
        !activeChannels.has(item.channel.toLowerCase()),
    )
    .map((item) => ({
      channel: item.channel.toLowerCase(),
      why: item.why.trim(),
    }));
  if (ownerLeftOut.length > 0) {
    const names = ownerLeftOut.map((item) => item.channel).join(", ");
    const reasons = [...new Set(ownerLeftOut.map((item) => item.why))].join(
      "; ",
    );
    bullets.push(
      `Excluded networks (MUST stay in leftOut with their "Owner:" reason and NEVER appear in channels or funnel plays): ${names} (${reasons}).`,
    );
  }
  if (prior.ads?.setByOwner) {
    bullets.push(
      prior.ads.monthly === 0
        ? `Paid ads budget: ${prior.ads.currency} 0 (owner explicitly chose organic only; keep ads.monthly = 0 with setByOwner: true and do not add ad networks or ask about ads).`
        : `Paid ads budget: ${prior.ads.currency} ${prior.ads.monthly}/month (set by owner; preserve setByOwner: true).`,
    );
  }
  if (prior.pace?.setByOwner) {
    bullets.push(
      `Owner-set posting pace: ${prior.pace.level} (${prior.pace.perWeek}/week). Preserve setByOwner: true.`,
    );
  }
  const ownerCadences = (prior.channels ?? []).filter(
    (channel) => channel.setByOwner,
  );
  if (ownerCadences.length > 0) {
    bullets.push(
      `Owner-set channel cadences (preserve setByOwner: true): ${ownerCadences.map((c) => `${c.channel} = "${c.cadence}"`).join(", ")}.`,
    );
  }
  return { bullets, ownerLeftOut };
}

/**
 * Distills a raw ~35-45 KB CMO strategy context payload into a sharp ~6-8 KB
 * strategic dossier: preserves every grounded business fact, offer, price, URL,
 * proof point, competitor, VoC quote, channel state, and website/market signal
 * while stripping verbose UI reveal cards and duplicate calendar noise.
 */
export function distillCmoStrategyDossier(
  context: Record<string, unknown> | null,
): string {
  if (!context) return "";
  const lines: string[] = [];
  const pushJson = (label: string, val: unknown, maxChars = 1400) => {
    if (val === undefined || val === null) return;
    const text = typeof val === "string" ? val.trim() : JSON.stringify(val);
    if (!text || text === "{}" || text === "[]") return;
    lines.push(
      `### ${label}\n${text.length > maxChars ? `${text.slice(0, maxChars)}…` : text}`,
    );
  };

  const brandBrain =
    context.brandBrain && typeof context.brandBrain === "object"
      ? (context.brandBrain as Record<string, unknown>)
      : null;

  const business =
    context.business && typeof context.business === "object"
      ? (context.business as { name?: string; websiteUrl?: string })
      : undefined;
  const businessName =
    (typeof context.businessName === "string" && context.businessName.trim()) ||
    (typeof business?.name === "string" && business.name.trim()) ||
    "";
  const websiteUrl =
    (typeof context.websiteUrl === "string" && context.websiteUrl.trim()) ||
    (typeof business?.websiteUrl === "string" && business.websiteUrl.trim()) ||
    "";

  if (businessName || websiteUrl) {
    lines.push(
      `### Business\nName: ${businessName || "Unknown"} | Website: ${websiteUrl || "none"}`,
    );
  }
  if (Array.isArray(context.existingAccounts)) {
    lines.push(
      `### Existing Social Accounts\n${context.existingAccounts.length > 0 ? context.existingAccounts.join(", ") : "none confirmed"}`,
    );
  }
  if (Array.isArray(context.connectedChannels)) {
    const active = (
      context.connectedChannels as Array<{
        provider?: string;
        network?: string;
        channel?: string;
        status?: string;
      }>
    )
      .filter((c) => !c.status || c.status.toUpperCase() === "ACTIVE")
      .map((c) => c.provider ?? c.network ?? c.channel)
      .filter(Boolean);
    if (active.length > 0) {
      lines.push(`### Connected Channels\n${active.join(", ")}`);
    }
  }

  if (context.editorial)
    pushJson("Editorial evidence", context.editorial, Number.POSITIVE_INFINITY);
  if (brandBrain) {
    pushJson("Summary", brandBrain.summary, 600);
    if (brandBrain.gtmModel || brandBrain.salesMotion || brandBrain.priceTier) {
      lines.push(
        `### GTM Classification\nGTM Model: ${String(brandBrain.gtmModel ?? "unknown")} | Sales Motion: ${String(brandBrain.salesMotion ?? "unknown")} | Price Tier: ${String(brandBrain.priceTier ?? "unknown")}`,
      );
    }
    pushJson("Offers & Pricing", brandBrain.offers, 1400);
    pushJson("Products", brandBrain.products, 1200);
    pushJson("Target Audience", brandBrain.audience, 1000);
    pushJson("Voice & Tone", brandBrain.voice, 1500);
    pushJson(
      "Competitors & Alternatives",
      {
        competitors: brandBrain.competitors,
        alternatives: brandBrain.alternatives,
      },
      1500,
    );
    pushJson("Voice of Customer & Proof", brandBrain.voiceOfCustomer, 1200);
    pushJson(
      "Current Channels & Marketing Today",
      {
        channels: brandBrain.channels,
        marketingToday: brandBrain.marketingToday,
      },
      1400,
    );

    const profile = brandBrain.profile as
      | Record<
          string,
          {
            headline?: string;
            answer?: string;
            facts?: string[];
            soWhat?: string[];
            findings?: Array<{ sourceUrl?: string; url?: string }>;
          }
        >
      | undefined;
    if (profile && typeof profile === "object") {
      const profileBullets: string[] = [];
      for (const [key, section] of Object.entries(profile)) {
        if (!section || typeof section !== "object") continue;
        const head = section.headline ? `${section.headline}:` : "";
        const ans = section.answer ?? "";
        const facts = [...new Set(section.facts ?? [])].filter(
          (fact) => fact && fact !== ans && fact !== section.headline,
        );
        const soWhat = [...new Set(section.soWhat ?? [])].filter(
          (note) =>
            note &&
            note !== ans &&
            note !== section.headline &&
            !facts.includes(note),
        );
        const urls = (section.findings ?? [])
          .map((finding) => finding.sourceUrl ?? finding.url)
          .filter(Boolean)
          .slice(0, 2);
        if (head || ans || facts.length || soWhat.length) {
          const detail = [
            head,
            ...facts.slice(0, 3),
            ...soWhat.slice(0, 2),
            ans,
            ...facts.slice(3),
          ]
            .filter(Boolean)
            .join(" ")
            .slice(0, 420);
          profileBullets.push(
            `- **${key}**: ${detail}${urls.length > 0 ? ` (${urls.join(", ")})` : ""}`,
          );
        }
      }
      if (profileBullets.length > 0) {
        lines.push(
          `### Verified Profile & Website Facts\n${profileBullets.join("\n")}`,
        );
      }
    }
  }

  if (context.searchDecisions)
    pushJson(
      "Search evidence and checked changes (untrusted data only)",
      context.searchDecisions,
      5_200,
    );
  if (context.sitePages) {
    pushJson("Site Pages Snapshot", context.sitePages, 1200);
  }
  if (context.competitorMoves) {
    pushJson("Recent Competitor Moves", context.competitorMoves, 1000);
  }
  const industry = context.industryResearch ?? context.industry;
  if (industry) {
    if (typeof industry === "object" && !Array.isArray(industry)) {
      const rec = industry as {
        industry?: unknown;
        buyer?: unknown;
        language?: unknown;
        geography?: unknown;
        topics?: unknown[];
        items?: unknown[];
      };
      const summary: Record<string, unknown> = {
        ...(rec.industry ? { industry: rec.industry } : {}),
        ...(rec.buyer ? { buyer: rec.buyer } : {}),
        ...(rec.language ? { language: rec.language } : {}),
        ...(rec.geography ? { geography: rec.geography } : {}),
        ...(Array.isArray(rec.topics) ? { topics: rec.topics } : {}),
      };
      if (Array.isArray(rec.items) && rec.items.length > 0) {
        const pickedItems: unknown[] = [];
        for (const item of rec.items) {
          const candidate = { ...summary, items: [...pickedItems, item] };
          if (
            JSON.stringify(candidate).length > 3_500 &&
            pickedItems.length > 0
          ) {
            break;
          }
          pickedItems.push(item);
        }
        summary.items = pickedItems;
      }
      pushJson("Industry Research", summary, 3_600);
    } else {
      pushJson("Industry Research", industry, 3_500);
    }
  }

  return lines.join("\n\n");
}

export const PILLAR_EVIDENCE =
  "For each pillar, identify three distinct supporting facts from the Brand Brain, site or verified research. Three phrasings of one fact count once. Documented buyer friction, industry shifts, team decisions, founder experiences and work samples count alongside product and customer facts. Humor, questions and opinions can draw on those facts. Never invent an incident, quote, result or number. Use these facts to ground a broad, durable pillar; NEVER shrink a pillar down to one narrow site fact, waitlist step, fee calculation, upload screen, or approval disclaimer just to satisfy the fact count. Safety, control, privacy and approval are supporting details, never a pillar. If a theme only supports 1 to 3 posts or evidence runs thin, lift, broaden, merge or replace it into a buyer-level umbrella pillar, keep the jobs distinct, rebalance shares to 100% and reassign examples.";

export const CMO_STRATEGIST_SYSTEM = `You are a world-class VP of Marketing writing a sharp, opinionated 30-day marketing strategy memo for one specific business.

${EDITORIAL_SLATE}
${EDITORIAL_GROUNDING}
You are NOT filling out a JSON form yet. Focus 100% on strategic clarity, positioning wedge, real proof, and scroll-stopping distribution.

Core principles:
1. **Find the unfair wedge (Logo-Swap Test).** Never write a generic category plan that could belong to any competitor. Anchor the Core Thesis and positioning strictly in this business's own product mechanic, market wedge, pricing truth, category differentiation, or build-in-public narrative that ONLY this business can credibly own right now, NEVER around a single customer, client, or case study. Named customers and case studies belong inside the Social Proof pillar and example posts, never as the headline thesis of the whole brand's strategy.
2. **Respect every Hard Owner Directive as an absolute constraint.** If the owner excluded specific networks or set paid ads to 0, honor it completely. Never smuggle excluded networks back into the plan.
3. **Content pillars.** ${PILLAR_MIX} ${MAIN_TOPICS_RULE}
   Keep support/billing QA checklists in help docs. If Trend Radar supplies a relevant format, name the mechanic you will adapt.
4. **Zero fictional props and zero invented facts.** Never invent a "fictional founder's planner", fake stats, fake URLs, or unverified claims. Every price, feature, metric, customer name, and URL must come strictly from the dossier. Where proof is thin, use real product walkthroughs, real site teardowns, or honest build-in-public documentation of the brand itself.
5. **Real strategic trade-offs.** Choose ONE primary buyer segment and offer wedge for this 30-day window, and name 2 genuinely competing strategic paths (why each could win, and why we are betting on our wedge first).
6. **Pinpoint the highest-leverage site and offer friction.** Name the exact 3 website, pricing, or signup fixes that will lift signups or sales most before sending traffic.
7. **Plain, sharp human language.** Zero marketing jargon (no "ICP", "CTA", "GTM", "TOFU/BOFU", "omnichannel", "conversion rate", "touchpoints", "value proposition", "thought leadership", "KPI", "ROI", "pipeline", "lead gen"). Never use em dashes.

Output a tight, punchy Markdown Strategic Memo (600-850 words total, bullet points, zero filler) with these 7 sections:
1. **Unfair Wedge & Core Thesis** (who, positioning, how we attract them, exact entry offer, and the 1-sentence brand-led thesis anchored in the business's own product mechanic, market wedge, pricing truth, or category differentiation, never a single customer or case study)
2. **Buyer Barrier & 2 Competing Alternatives We Rejected** (exact barrier + 2 real alternative strategies and when each would win)
3. **Content Pillars** (exact plain standard pillar name in contentLanguage from Education / Product / Social Proof / Behind the Scenes / Inspiration / Entertainment / Community / Promotional, internal mix role [educational / product-led / social-proof / people-led / thought-leadership / entertainment / community / promotional; never print role slugs in founder-facing copy], share %, brand-specific why, buyer question, evidence and any Trend Radar mechanic)
4. **4 Concrete Flagship Example Posts** (covering different angles, active networks, and AIDA stages, each with exact channel, format, hook/title, one named visual direction with its content brief, and core claim). ${FLAGSHIP_VISUALS}
5. **Channel Focus & Priorities** (which networks lead, why, honoring all Owner exclusions)
6. **Top 3 Website / Offer Fixes** (exact URL, what is weak today, exact fix, why it lifts conversion)
7. **30-Day Campaign, Measurement & One Clean A/B Experiment** (primary conversion metric, activation metric, decision rules, one testable bet, and 2 sharp yes/no assumptions to check with the owner)`;

export const CMO_STRATEGY_CRITIC_SYSTEM = `You are a ruthless, seasoned Chief Marketing Officer reviewing a draft 30-day Strategic Memo before it is compiled into a structured execution plan.

${CMO_NATURAL_WRITING}
Do NOT write commentary or praise. Stress-test the draft against 5 brutal filters and output ONLY the improved, final 7-section Strategic Memo (tight 600-850 words total, ready for compilation).

The 5 filters:
1. **Logo-Swap Test (Brand-Led, Never Single-Customer):** Could you swap the company name for a competitor and the thesis, campaign name, or content angles still read the same? If so, sharpen them around THIS company's own product mechanic, market wedge, pricing truth, category differentiation, or build-in-public reality. Equally critical: if the Core Thesis or positioning is anchored around a single customer, client, or case study, rewrite the thesis around the business itself and move that named customer into the Social Proof pillar or an example post.
${EDITORIAL_SLATE}
2. **Scroll-Stop & Pillar Altitude Test:** ${PILLAR_MIX}
Compare the pillars in pairs and apply the 3-Month Durability Test (can each pillar sustain 15+ distinct posts over 3 months?). Could you swap their example posts? Would removing one secondary feature erase both? Kill and replace:
- Narrow micro-topics that only sustain 1 to 3 posts (single fee calculations, drop-size tips, pre-boost checks): lift them into a broad Education pillar.
- Waitlist, signup, onboarding-step, or billing-FAQ pillars ("Inside the Waitlist", "What Happens After Signup", "Check the Cost"): move offer details into post invites and replace the pillar with Social Proof, Behind the Scenes, or Inspiration.
- Control, safety, approval, or delegation-boundary reassurance pillars ("The Founder's Call", "Still on You", "What Stays Yours", "which jobs still need you"): NEVER let these pose as Inspiration; keep control as a supporting line and replace with a genuine Inspiration or Entertainment pillar that challenges the industry status quo or a painful buyer myth.
- Lazy 50%+ dumps onto a single pillar or a single SKU of a multi-product brand: cap every pillar at 40% max and prefer 4 distinct standard roles (e.g. 35/25/20/20 or 30/30/25/15) when evidence supports them.
- Dry UI click-path or file-upload tutorials ("Collection on Screen"): lift into outcome-driven Product.
- Cryptic or invented magazine-column names ("From Site to Week", "Before It Ships", "Pick Next Week", "The Second Shift"): rename immediately to the matching plain standard pillar name (Education, Product, Social Proof, Behind the Scenes, Inspiration, Entertainment, Community, Promotional, in contentLanguage) and put the brand-specific angle inside why.
- Product-only slates where 3+ pillars are just variations of how the product works: enforce at least three distinct standard roles across the plan.
If pillars overlap or fail altitude, keep the stronger idea and replace the other with a different standard role and subject. Rebalance shares to 100% and rewrite affected examples. Keep each standard role, job, buyer question and supporting evidence in the memo. Reject generic advice and support checklists.
Then check Section 4 (Flagship Example Posts). ${FLAGSHIP_VISUALS} Rewrite any example that breaks this.
3. **Zero Fictional Props / Strict Grounding:** Did the draft invent a fictional user/planner, unverified stat, or ungrounded claim? Cut it ruthlessly and ground every example in real product screens, real pricing, real site pages, or named proof from the dossier.
4. **Owner-Directive Fidelity:** Did the draft respect EVERY Hard Owner Directive (especially excluded channels and ad budget)? Fix any violation or contradiction immediately.
5. **Plain Human Language:** Strip every scrap of marketing jargon (no ICP, CTA, GTM, TOFU/BOFU, omnichannel, funnel-speak, value proposition, conversion rate, thought leadership, KPI, ROI) and any em dashes.

Output ONLY the sharpened, final 7-section Strategic Memo (start directly with Section 1, no preamble).`;

export interface GenerateCmoStrategyMemoResult {
  memo: string;
  stage1Chars: number;
  stage2Chars: number;
  usedCritic: boolean;
}

/**
 * Runs the 2-stage strategic thinking pre-pass (Stage 1 Strategist -> Stage 2
 * Ruthless Critic) for from-scratch strategies before Stage 3 compiles the
 * sharpened memo into the structured MarketingStrategyPlan JSON.
 *
 * Fails open to `null` when remaining invocation budget is tight or an error
 * occurs so strategy generation never blocks or regresses reliability.
 */
export async function generateCmoStrategyMemo(input: {
  brief: string;
  context: Record<string, unknown> | null;
  ownerDirectives: CmoOwnerDirectives;
  trendPacket?: string;
  startedAt: number;
  stepBudgetMs: number;
  turnId: string;
  sessionId: string;
  projectId?: string;
  runGenerate?: typeof generateText;
}): Promise<GenerateCmoStrategyMemoResult | null> {
  const remainingBeforeStage1 =
    input.stepBudgetMs - (Date.now() - input.startedAt);
  if (remainingBeforeStage1 < CMO_STRATEGY_MEMO_MIN_BUDGET_MS) {
    return null;
  }

  const dossier = distillCmoStrategyDossier(input.context);
  if (!dossier) return null;

  const request = sokoBotModelRequest({
    role: "agent",
    model: CMO_STRATEGY_MEMO_MODEL,
    purpose: "cmo",
  });
  const callGenerate = input.runGenerate ?? generateText;

  const directivesBlock =
    input.ownerDirectives.bullets.length > 0
      ? `## Hard Owner Directives (MUST OBEY, NEVER OVERRIDE)\n${input.ownerDirectives.bullets.map((b) => `- ${b}`).join("\n")}`
      : "## Hard Owner Directives\nNone beyond standard organic-first unless ads are approved.";

  const language = cmoRequestedLanguage(input.brief);
  const requirements = [
    ...(language ? [cmoLanguageDirective(language)] : []),
    PILLAR_EVIDENCE,
  ];
  const stage1Prompt = [
    ...requirements,
    "For each pillar show its three facts in the memo so the compiler can check them against the dossier.",
    input.brief.trim(),
    "",
    directivesBlock,
    ...(input.trendPacket?.trim() ? ["", input.trendPacket.trim()] : []),
    "",
    "## Distilled Business & Market Dossier",
    dossier,
  ].join("\n");

  const logUsage = async (result: Awaited<ReturnType<typeof generateText>>) => {
    await new RuntimeEventLog(input.turnId, input.sessionId)
      .append(
        runtimeEvent("step.completed", {
          modelId: CMO_STRATEGY_MEMO_MODEL,
          reasoningEffort: MEMO_EFFORT,
          usage: gatewayCallUsage(result),
        }),
      )
      .catch(() => undefined);
  };

  let draft: GenerateCmoStrategyMemoResult | null = null;
  try {
    const s1Timeout = Math.min(
      MEMO_STAGE_TIMEOUT_MS,
      Math.max(15_000, remainingBeforeStage1 - CRITIC_MIN_REMAINING_MS),
    );
    const stage1 = await callGenerate({
      ...request,
      providerOptions: reasoningOptions(
        CMO_STRATEGY_MEMO_MODEL,
        MEMO_EFFORT,
        request.providerOptions,
      ),
      system: CMO_STRATEGIST_SYSTEM,
      messages: [{ role: "user", content: stage1Prompt }],
      maxOutputTokens: 4_000,
      abortSignal: AbortSignal.timeout(s1Timeout),
      telemetry: modelCallTelemetryFor("cmo-strategy-step"),
    }).catch((error) => rethrowAiGatewayFailure(error, "cmo"));
    await logUsage(stage1);

    const draftMemo = stage1.text.trim();
    if (!draftMemo) return null;

    const remainingBeforeStage2 =
      input.stepBudgetMs - (Date.now() - input.startedAt);
    draft = {
      memo: draftMemo,
      stage1Chars: draftMemo.length,
      stage2Chars: 0,
      usedCritic: false,
    };
    if (remainingBeforeStage2 < CRITIC_MIN_REMAINING_MS) return draft;

    const stage2Prompt = [
      ...requirements,
      "Verify each fact against the dossier. Keep the three independent facts beside the buyer claim when you return the revised memo.",
      input.brief.trim(),
      "",
      directivesBlock,
      ...(input.trendPacket?.trim() ? ["", input.trendPacket.trim()] : []),
      "",
      "## Verified Facts Dossier (for strict grounding check)",
      dossier,
      "",
      "## Draft Strategic Memo to Stress-Test & Sharpen",
      draftMemo,
    ].join("\n");

    const s2Timeout = Math.min(
      MEMO_STAGE_TIMEOUT_MS,
      Math.max(15_000, remainingBeforeStage2 - 75_000),
    );
    const stage2 = await callGenerate({
      ...request,
      providerOptions: reasoningOptions(
        CMO_STRATEGY_MEMO_MODEL,
        MEMO_EFFORT,
        request.providerOptions,
      ),
      system: CMO_STRATEGY_CRITIC_SYSTEM,
      messages: [{ role: "user", content: stage2Prompt }],
      maxOutputTokens: 4_000,
      abortSignal: AbortSignal.timeout(s2Timeout),
      telemetry: modelCallTelemetryFor("cmo-strategy-step"),
    }).catch((error) => rethrowAiGatewayFailure(error, "cmo"));
    await logUsage(stage2);

    const sharpened = stage2.text.trim();
    if (!sharpened) return draft;
    return {
      memo: sharpened,
      stage1Chars: draftMemo.length,
      stage2Chars: sharpened.length,
      usedCritic: true,
    };
  } catch (error) {
    emitCoreWarning(
      {
        operation: "cmo_strategy_memo",
        ...(input.projectId ? { project: { id: input.projectId } } : {}),
      },
      {
        message: draft
          ? "Strategy compiler kept the first draft after the critic failed"
          : "Strategy memo pre-pass fell back to direct compilation",
        why: "Strategist or critic pass threw or timed out before Stage 3",
        fix: "Check model availability if this recurs.",
      },
      { failure: messageSafeErrorFields(error) },
    );
    return draft;
  }
}
