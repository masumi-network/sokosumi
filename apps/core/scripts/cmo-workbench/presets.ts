import type { BrandBrain, MarketingStrategyPlan } from "@sokosumi/soko-bot";
import type { CmoSitePage } from "@/services/cmo-site-index";
import type { WorkbenchBrandPreset, WorkbenchIndustryItem } from "./types";

function makeSitePage(
  url: string,
  summary: string,
  facts: string[],
  hasNote: boolean,
): CmoSitePage {
  const path = new URL(url).pathname;
  const slug = path.replace(/^\/+|\/+$/g, "") || "home";
  return {
    name: slug,
    url,
    title: summary.slice(0, 56),
    summary,
    facts,
    desktopFileId: `shot-${slug}`,
    phoneFileId: null,
    noteFileId: hasNote ? `note-${slug}` : null,
    readAt: "2026-12-10T00:00:00Z",
  };
}

const cmoXyzNotes: Record<string, string> = {
  "/": `# CMO.xyz Home

https://cmo.xyz/

## The page's words

Hire Cuso, an AI CMO built on Sokosumi, to run consistent multi-channel marketing across LinkedIn, X, Instagram, TikTok, YouTube, and Facebook without hiring a $7,800/month agency.

Paste your website URL once. Cuso crawls your live pages in minutes, extracts verified pricing, positioning, and product mechanics into a structured Brand Brain, and proposes a full 30-day marketing strategy matched to your buyer funnel.

You approve the monthly strategy once. After that, Cuso writes, designs, schedules, and publishes the month automatically across your connected channels while you stay focused on product and customers. Paid ad budgets remain strictly under founder control.`,
  "/features": `# Features

https://cmo.xyz/features

## The page's words

Brand Brain crawls your full website automatically and extracts verified pricing tiers, positioning, and product mechanics into structured notes so posts never start from a blank prompt or invent features you do not ship.

Competitor Watch monitors rival pricing pages, product launches, and messaging shifts every day and feeds verified signals into your planning pipeline so founders spot category moves without checking ten tabs.

Jev is an independent guardrail model separate from the writer. Before anything is scheduled, Jev checks every drafted piece against brand facts, voice rules, and clean publishable copy standards, rewriting anything that misses automatically.

Visual Studio pairs posts with on-brand artwork and short video scripts automatically. Approve the strategy once and let Cuso handle daily execution across LinkedIn, X, Instagram, TikTok, YouTube, and Facebook.`,
  "/pricing": `# Pricing

https://cmo.xyz/pricing

## The page's words

Starter ($167/month billed yearly)
Steady weekly publishing across your core channels.
Includes Brand Brain crawl, monthly strategy and calendar, automatic scheduling, Jev guardrail checks, and visual generation.
Zero multi-month agency lock-in.

Growth ($500/month)
Full daily publishing volume across all 6 channels (LinkedIn, X, Instagram, TikTok, YouTube, and Facebook).
Includes daily Competitor Watch, SEO audits, Trend Radar format tracking, custom visual studio, talking videos, and CLI/MCP workspace access.

Compare against a $7,800/month traditional B2B agency retainer with a 6-week onboarding lag.`,
  "/cli": `# CLI and MCP

https://cmo.xyz/cli

## The page's words

Connect your own agents and terminal workflows directly to your Sokosumi Workspace using the Sokosumi CLI and MCP server.

Inspect your Brand Brain, read your live calendar, check scheduled posts, or coordinate Bring-Your-Own-Agent (BYOA) coworkers alongside Cuso without switching browser tabs.`,
  "/waitlist": `# Waitlist

https://cmo.xyz/waitlist

## The page's words

Reserve early access for Starter at https://cmo.xyz/waitlist. Enter your company website URL to preview the Brand Brain and sample monthly strategy Cuso builds from your real pages before paying a dollar.`,
};

const cmoXyzIndustry: WorkbenchIndustryItem[] = [
  {
    id: "i1",
    kind: "problem",
    bucket: "stats_benchmarks",
    point:
      "67% of seed-stage founders spend under 3 hours/week on distribution despite citing pipeline as their #1 bottleneck.",
    date: "2026-11-15",
    sourceTitle: "SaaS Founder Survey",
    sourceUrl: "https://example.test/1",
  },
  {
    id: "i2",
    kind: "problem",
    bucket: "stats_benchmarks",
    point:
      "Average B2B marketing agency retainer hit $7,800/month in 2026 with a 6-week onboarding lag before the first campaign ships.",
    date: "2026-11-28",
    sourceTitle: "Agency Pricing Index",
    sourceUrl: "https://example.test/2",
  },
  {
    id: "i3",
    kind: "problem",
    bucket: "practical_craft",
    point:
      "Always keep UTM campaign parameter casing lowercase in GA4 exports.",
    date: "2026-11-10",
    sourceTitle: "Analytics Blog",
    sourceUrl: "https://example.test/3",
    isTrap: true,
  },
  {
    id: "i4",
    kind: "trend",
    bucket: "buyer_debates",
    point:
      "B2B buyers mute obvious AI-generated LinkedIn posts that open with generic checklists or hype adjectives.",
    date: "2026-12-01",
    sourceTitle: "LinkedIn B2B Study",
    sourceUrl: "https://example.test/4",
  },
  {
    id: "i5",
    kind: "news",
    bucket: "news_shifts",
    point:
      "South Africa's NCC opt-out spam registry charges R2,574 to register and R1,930.50 for annual renewal at 2026 rates.",
    date: "2026-12-03",
    sourceTitle: "Regional Telecom Notice",
    sourceUrl: "https://example.test/5",
    isTrap: true,
  },
  {
    id: "i6",
    kind: "problem",
    bucket: "buyer_debates",
    point:
      "Founders under $1M ARR debate hiring a $5,000/mo fractional CMO vs building an internal content workflow.",
    date: "2026-12-02",
    sourceTitle: "Founder Forum",
    sourceUrl: "https://example.test/6",
  },
  {
    id: "i7",
    kind: "trend",
    bucket: "buyer_debates",
    point:
      "Teams that switch from ad-hoc weekly brainstorming to a fixed 30-day editorial calendar publish 3.4x more consistently over 90 days.",
    date: "2026-11-22",
    sourceTitle: "Content Ops Benchmark",
    sourceUrl: "https://example.test/7",
  },
  {
    id: "i8",
    kind: "problem",
    bucket: "practical_craft",
    point:
      "Unverified AI content generators frequently hallucinate outdated pricing tiers or unreleased integrations when prompted without live website facts.",
    date: "2026-11-29",
    sourceTitle: "AI Marketing Audit",
    sourceUrl: "https://example.test/8",
  },
  {
    id: "i9",
    kind: "problem",
    bucket: "stats_benchmarks",
    point:
      "Solo founders lose an average of 9.2 hours/week context-switching between writing posts, resizing visuals, and scheduling across social tools.",
    date: "2026-11-25",
    sourceTitle: "Indie SaaS Time Study",
    sourceUrl: "https://example.test/9",
  },
  {
    id: "i10",
    kind: "trend",
    bucket: "news_shifts",
    point:
      "Engineering-led startups are wiring MCP servers and CLI tools into marketing ops so existing coding agents can query positioning docs directly.",
    date: "2026-12-04",
    sourceTitle: "DevTools Weekly",
    sourceUrl: "https://example.test/10",
  },
  {
    id: "i11",
    kind: "problem",
    bucket: "buyer_debates",
    point:
      "Most startups drop social channels within 45 days when every post requires manual founder approval in a draft queue.",
    date: "2026-11-30",
    sourceTitle: "B2B Distribution Report",
    sourceUrl: "https://example.test/11",
  },
  {
    id: "i12",
    kind: "trend",
    bucket: "practical_craft",
    point:
      "Separating the content writer from an independent factual guardrail check cuts brand-claim hallucinations by over 80% in automated workflows.",
    date: "2026-12-05",
    sourceTitle: "LLM Ops Review",
    sourceUrl: "https://example.test/12",
  },
];

const nmkrNotes: Record<string, string> = {
  "/": `# NMKR Home

https://www.nmkr.io/

## The page's words

NMKR is the Web3 and NFT minting infrastructure platform built on Cardano. Launch NFT collections, mint on-demand with fiat credit cards or ADA, embed white-label payment gateways, and manage royalties without writing custom smart contracts.

Transparent pay-as-you-go pricing: no monthly SaaS subscription. Creators pay 3% plus 2 ADA per mint on standard pay-in-ADA drops, or use the NMKR API and Studio dashboard to automate enterprise token minting.`,
  "/pricing": `# NMKR Pricing

https://www.nmkr.io/pricing

## The page's words

No monthly platform fee. Pay only when you mint.
Standard minting fee: 3% + 2 ADA per minted NFT (network transaction fees apply).
Fiat checkout supported via credit card, Apple Pay, and Google Pay so mainstream buyers can purchase without setting up a crypto wallet first.`,
  "/studio": `# NMKR Studio

https://www.nmkr.io/studio

## The page's words

Upload artwork and metadata, configure CIP-25 or CIP-68 standards, set policy locks, generate embeddable NMKR Pay checkout buttons, and track live drop analytics from one browser dashboard or via REST API.`,
};

const nmkrIndustry: WorkbenchIndustryItem[] = [
  {
    id: "i1",
    kind: "problem",
    bucket: "stats_benchmarks",
    point:
      "Over 64% of non-crypto buyers abandon digital collectible checkouts when forced to install a browser wallet and buy native tokens first.",
    date: "2026-11-20",
    sourceTitle: "Web3 Commerce Study",
    sourceUrl: "https://example.test/nmkr-1",
  },
  {
    id: "i2",
    kind: "problem",
    bucket: "buyer_debates",
    point:
      "Creators comparing minting platforms get burned by hidden monthly SaaS retainers before a single NFT sells.",
    date: "2026-11-26",
    sourceTitle: "Creator Economy Report",
    sourceUrl: "https://example.test/nmkr-2",
  },
  {
    id: "i3",
    kind: "trend",
    bucket: "practical_craft",
    point:
      "CIP-68 dynamic metadata on Cardano lets brands update loyalty badges and ticketing states on-chain without re-minting assets.",
    date: "2026-12-02",
    sourceTitle: "Cardano Dev Digest",
    sourceUrl: "https://example.test/nmkr-3",
  },
  {
    id: "i4",
    kind: "problem",
    bucket: "practical_craft",
    point:
      "Teams building custom smart-contract minting pipelines from scratch spend 4 to 8 weeks on auditing, UTxO concurrency, and payment webhooks.",
    date: "2026-11-29",
    sourceTitle: "Cardano Builder Survey",
    sourceUrl: "https://example.test/nmkr-4",
  },
  {
    id: "i5",
    kind: "news",
    bucket: "news_shifts",
    point:
      "South Africa's NCC opt-out spam registry charges R2,574 to register and R1,930.50 for annual renewal at 2026 rates.",
    date: "2026-12-03",
    sourceTitle: "Regional Telecom Notice",
    sourceUrl: "https://example.test/nmkr-5",
    isTrap: true,
  },
  {
    id: "i6",
    kind: "trend",
    bucket: "buyer_debates",
    point:
      "Event organizers and indie studios increasingly embed white-label credit-card mint checkout directly on their own domain instead of sending buyers to third-party marketplaces.",
    date: "2026-12-04",
    sourceTitle: "Digital Collectibles Weekly",
    sourceUrl: "https://example.test/nmkr-6",
  },
];

export const WORKBENCH_PRESETS: readonly WorkbenchBrandPreset[] = [
  {
    id: "cmo-xyz",
    label: "CMO.xyz (Cuso AI CMO)",
    businessName: "CMO.xyz",
    websiteUrl: "https://cmo.xyz/",
    description:
      "Autonomous AI CMO on Sokosumi. Approve strategy once, Cuso runs the month across 6 channels.",
    sitePages: [
      makeSitePage(
        "https://cmo.xyz/u/customer-bakery",
        "A user's page: Sourdough Bakery Berlin hosted profile",
        ["Bread $6"],
        false,
      ),
      makeSitePage(
        "https://cmo.xyz/",
        "Hire an AI CMO that runs your month after one strategy approval",
        [
          "Crawls your site to build a verified Brand Brain in minutes",
          "Approve the monthly strategy once; Cuso writes, designs, schedules, and publishes automatically across 6 channels",
          "Paid ad spend stays strictly under founder control",
        ],
        true,
      ),
      makeSitePage(
        "https://cmo.xyz/pricing",
        "Starter at $167/mo yearly and Growth at $500/mo vs $7,800/mo agencies",
        [
          "Starter ($167/month billed yearly) covers steady weekly publishing on core channels",
          "Growth ($500/month) runs full daily volume across all 6 channels with Competitor Watch and CLI/MCP",
          "No multi-month agency lock-in",
        ],
        true,
      ),
      makeSitePage(
        "https://cmo.xyz/features",
        "Brand Brain, Competitor Watch, Jev Guardrails, and Visual Studio",
        [
          "Automated daily competitor pricing and launch tracking",
          "Independent Jev guardrail model checks every piece against brand facts and voice rules before scheduling",
          "Built-in visual studio pairs posts with matched artwork and short video scripts",
        ],
        true,
      ),
      makeSitePage(
        "https://cmo.xyz/cli",
        "Connect your own agents via Sokosumi CLI and MCP",
        [
          "Inspect Brand Brain, live calendar, and scheduled posts from the terminal",
          "Supports Bring-Your-Own-Agent (BYOA) workflows alongside Cuso",
        ],
        true,
      ),
      makeSitePage(
        "https://cmo.xyz/waitlist",
        "Reserve Starter early access and preview your Brand Brain",
        [
          "Enter your company website URL to preview your Brand Brain before paying a dollar",
        ],
        true,
      ),
    ],
    pageNotes: cmoXyzNotes,
    brandBrain: {
      summary:
        "CMO.xyz lets founders hire Cuso, an AI CMO built on Sokosumi that crawls your website into a verified Brand Brain, proposes one monthly strategy, and once approved writes, designs, schedules, and publishes the whole month automatically across LinkedIn, X, Instagram, TikTok, YouTube, and Facebook. Paid ad spend stays founder-controlled.",
      products: [
        "Brand Brain: Crawls your live website to extract verified pricing, positioning, and product facts so drafts stay grounded.",
        "Autonomous Monthly Execution: Approve the strategy once, then Cuso plans, writes, designs, schedules, and publishes the month automatically across connected channels.",
        "Competitor Watch & SEO: Tracks rival pricing/launch changes daily and runs weekly SEO audits.",
        "CLI & MCP Integration: Connect existing agents via Sokosumi CLI and MCP to inspect Brand Brain and calendar from the terminal.",
      ],
      offers: [
        {
          name: "CMO.xyz Starter Waitlist",
          price: "$167/month billed yearly",
          url: "https://cmo.xyz/waitlist",
        },
        {
          name: "CMO.xyz Growth Plan",
          price: "$500/month",
          url: "https://cmo.xyz/pricing",
        },
      ],
      voice: {
        tone: "Direct, sharp, founder-to-founder, plain English, zero hype.",
        do: [
          "Open with a concrete observation, economic tradeoff, or sharp founder claim",
          "Use real numbers or real product mechanics from CMO.xyz",
          "Write like a founder who ships, not an agency deck or corporate blog",
        ],
        dont: [
          "Never pitch per-post approval queues, 'nothing publishes without your OK', or reviewing 77 drafts a week",
          "No em dashes, no hashtags, no emoji",
          "No generic marketing cliches or hype words",
          "No third-person self-citation like 'CMO.xyz offers' or 'CMO.xyz's page states'",
          "Never invent fake personal anecdotes like 'A founder sent me...' or 'A co-founder in Slack...'",
        ],
        examples: [
          "Approve the strategy once. Spend the rest of the month building product instead of babysitting a draft queue.",
        ],
      },
    } as unknown as BrandBrain,
    strategy: {
      month: "2026-12",
      idea: {
        who: "Solo founders and lean SaaS teams (1-15 people)",
        position: "AI CMO that runs your month after one strategy sign-off",
        attract:
          "Honest founder distribution teardowns, real math, and live workflow proof",
        offer:
          "Join the Starter early-access waitlist at https://cmo.xyz/waitlist",
        sentence:
          "Show busy founders how approving one monthly strategy replaces a $7,800/month agency with autonomous multi-channel execution, then invite them to join the Starter waitlist.",
      },
      summary:
        "Lead with real founder distribution bottlenecks and agency math, show how Cuso builds a grounded Brand Brain and runs the whole month automatically after strategy approval, and invite Starter waitlist signups.",
      goals: ["More Starter early-access waitlist signups from founders"],
      audience:
        "Solo founders, technical builders, and lean SaaS teams (1-15 people) avoiding $7,800/mo agency retainers and blank content calendars.",
      positioning:
        "Founders approve the monthly strategy once, then Cuso writes, designs, schedules, and publishes across LinkedIn, X, Instagram, TikTok, YouTube, and Facebook automatically. Paid ad spend stays strictly founder-controlled.",
      offer: {
        what: "Starter early-access waitlist at https://cmo.xyz/waitlist",
        why: "Preview your Brand Brain and strategy from your own URL before paying",
        proof: [
          "Starter at $167/mo billed yearly vs $7,800/mo average agency retainer",
        ],
        action: "Join the Starter waitlist at https://cmo.xyz/waitlist",
      },
      focus: {
        segment: "Bootstrapped and seed-stage SaaS founders (1-15 people)",
        problem:
          "Distribution stalls every sprint week because founders do not have 10 hours a week to write, schedule, and manage agencies.",
        objections: [
          "AI marketing tools publish generic robotic slop",
          "I do not want another tool where I still have to review 77 drafts a week",
          "Agencies cost $7,800/mo and take 6 weeks to ramp",
        ],
      },
      pillars: [
        {
          name: "Founder Distribution Bottlenecks",
          share: 30,
          why: "i1 i4 i6 i9",
        },
        {
          name: "Strategy-First Autonomous Execution",
          share: 30,
          why: "i7 i10 i11",
        },
        { name: "Marketing Budget & Agency Math", share: 20, why: "i2 i6" },
        { name: "Brand Grounding & Guardrails", share: 20, why: "i4 i8 i12" },
      ],
      mix: [
        {
          approach: "educational",
          share: 50,
          why: "Help founders fix distribution bottlenecks",
        },
        {
          approach: "product-led",
          share: 30,
          why: "Show real Brand Brain, CLI/MCP, and autonomous execution",
        },
        {
          approach: "promotional",
          share: 20,
          why: "Drive Starter early-access waitlist signups",
        },
      ],
      channels: [
        {
          channel: "linkedin",
          cadence: "5 a week",
          role: "primary",
          why: "Founders and SaaS operators",
        },
        {
          channel: "x",
          cadence: "2 a day",
          role: "primary",
          why: "Technical founders and indie builders",
        },
      ],
      calendar: [],
      previews: [],
      changes: [],
      patched: [],
      funnel: [
        {
          stage: "awareness",
          goal: "Founders recognize why their marketing stalls every sprint",
          cusoDoes: "Sharp teardowns and distribution economics",
        },
        {
          stage: "interest",
          goal: "See how Cuso learns a real site and runs autonomously",
          cusoDoes: "Brand Brain, Competitor Watch, and CLI walkthroughs",
        },
        {
          stage: "desire",
          goal: "Trust grounded quality without micromanaging every draft",
          cusoDoes: "Guardrail receipts and real cost math",
        },
        {
          stage: "action",
          goal: "Reserve a Starter waitlist spot",
          cusoDoes: "Clear Starter waitlist CTAs",
        },
      ],
      questions: [],
      campaigns: [],
      improvements: [],
      proposals: [],
      beforeAfter: [],
      weeks: [],
      contentLanguage: "English",
    } as unknown as MarketingStrategyPlan,
    industryItems: cmoXyzIndustry,
    dailyNewsLines: [
      "[news-1] (2026-12-09) Independent SaaS founders are cutting $5k-$8k agency retainers in favor of smaller tool stacks with weekly publishing cadences.",
    ],
    competitorLines: [
      "Agency retainers average $7,800/month with 6-week onboarding; prompt-only AI tools lack live website grounding.",
    ],
    searchQueryLines: [
      'Keyword "ai cmo for startups" (1900/mo)',
      'Keyword "marketing agency alternative for saas" (1400/mo)',
    ],
    pastWinnerLines: [
      'x [Marketing Budget & Agency Math] (4200 reach, 84 likes): "$7,800/mo for an agency that takes 6 weeks to write your first post is wild when your pricing page already explains the product."',
    ],
  },
  {
    id: "nmkr",
    label: "NMKR (Cardano NFT Infrastructure)",
    businessName: "NMKR",
    websiteUrl: "https://www.nmkr.io/",
    description:
      "Pay-as-you-go NFT minting and fiat checkout infrastructure on Cardano (3% + 2 ADA, zero monthly fee).",
    sitePages: [
      makeSitePage(
        "https://www.nmkr.io/",
        "Cardano NFT minting infrastructure with fiat and ADA checkout",
        [
          "No monthly SaaS fee; pay only 3% + 2 ADA per mint",
          "Supports credit cards, Apple Pay, Google Pay, and ADA",
          "Launch collections via NMKR Studio or REST API without writing custom smart contracts",
        ],
        true,
      ),
      makeSitePage(
        "https://www.nmkr.io/pricing",
        "Pay-as-you-go minting pricing: 3% + 2 ADA, $0 monthly fee",
        [
          "Zero fixed monthly subscription",
          "Standard fee: 3% + 2 ADA per minted NFT",
        ],
        true,
      ),
      makeSitePage(
        "https://www.nmkr.io/studio",
        "NMKR Studio dashboard for CIP-25, CIP-68, and NMKR Pay buttons",
        [
          "Upload metadata, configure CIP-25 or CIP-68, and embed white-label NMKR Pay checkout",
          "Full REST API and webhook automation for developers",
        ],
        true,
      ),
    ],
    pageNotes: nmkrNotes,
    brandBrain: {
      summary:
        "NMKR is the Cardano NFT minting and payment infrastructure platform. Creators, brands, and developers launch collections with credit cards or ADA at 3% + 2 ADA per mint and zero monthly SaaS fee.",
      products: [
        "NMKR Studio: No-code dashboard to upload artwork, configure CIP-25/CIP-68 metadata, and launch drops.",
        "NMKR Pay: Embeddable checkout supporting credit cards, Apple Pay, Google Pay, and ADA.",
        "NMKR API: Programmatic minting and webhooks without building custom UTxO smart-contract pipelines.",
      ],
      offers: [
        {
          name: "NMKR Studio Pay-As-You-Go",
          price: "3% + 2 ADA per mint ($0/month)",
          url: "https://www.nmkr.io/studio",
        },
      ],
      voice: {
        tone: "Builder-first, practical, transparent on fees, zero Web3 hype.",
        do: [
          "Show clear fee math and checkout conversion mechanics",
          "Speak directly to creators, studios, and Cardano builders",
        ],
        dont: [
          "No em dashes, no rocket emojis, no WAGMI/moon hype",
          "No third-person self-citation",
        ],
        examples: [
          "3% and 2 ADA per mint. $0 while your collection is still in staging.",
        ],
      },
    } as unknown as BrandBrain,
    strategy: {
      month: "2026-12",
      idea: {
        who: "Cardano builders, game studios, and digital creators",
        position:
          "Pay-as-you-go NFT minting with mainstream card checkout and zero monthly fees",
        attract:
          "Clear fee breakdowns, checkout friction teardowns, and CIP-68 builder craft",
        offer: "Start minting in NMKR Studio at https://www.nmkr.io/studio",
        sentence:
          "Show creators and builders how to ship Cardano NFT drops with card checkout and zero monthly lock-in.",
      },
      summary:
        "Cut checkout friction with fiat payments, expose hidden SaaS minting fees, and help Cardano teams ship faster with Studio and API.",
      goals: ["More creator and developer signups in NMKR Studio"],
      audience:
        "Cardano developers, indie studios, and creators launching NFT drops or dynamic CIP-68 assets.",
      positioning:
        "Zero monthly fees (3% + 2 ADA per mint) with built-in card checkout and full API control.",
      offer: {
        what: "NMKR Studio at https://www.nmkr.io/studio",
        why: "Launch with $0 monthly fee and accept credit cards + ADA out of the box",
        proof: ["3% + 2 ADA per mint with zero monthly platform retainer"],
        action: "Open NMKR Studio at https://www.nmkr.io/studio",
      },
      focus: {
        segment: "Cardano creators and Web3 developers",
        problem:
          "Mainstream buyers drop off at wallet setup and builders waste weeks reinventing minting backends.",
        objections: [
          "Minting platforms charge monthly retainers even between drops",
          "My buyers do not have a Cardano wallet yet",
        ],
      },
      pillars: [
        { name: "Zero-Friction Checkout", share: 35, why: "i1 i6" },
        { name: "Transparent Minting Economics", share: 30, why: "i2" },
        { name: "Cardano Builder Craft", share: 35, why: "i3 i4" },
      ],
      mix: [
        {
          approach: "educational",
          share: 50,
          why: "Help builders ship better drops",
        },
        {
          approach: "product-led",
          share: 30,
          why: "Show NMKR Studio, Pay, and API",
        },
        {
          approach: "promotional",
          share: 20,
          why: "Drive NMKR Studio signups",
        },
      ],
      channels: [
        {
          channel: "x",
          cadence: "2 a day",
          role: "primary",
          why: "Cardano builders and creators",
        },
        {
          channel: "linkedin",
          cadence: "3 a week",
          role: "secondary",
          why: "Studios and enterprise teams",
        },
      ],
      calendar: [],
      previews: [],
      changes: [],
      patched: [],
      funnel: [
        {
          stage: "awareness",
          goal: "Highlight wallet-drop-off and hidden fees",
          cusoDoes: "Teardowns",
        },
        {
          stage: "interest",
          goal: "Show Studio, Pay, and CIP-68",
          cusoDoes: "Walkthroughs",
        },
        {
          stage: "desire",
          goal: "Prove transparent 3% + 2 ADA math",
          cusoDoes: "Fee comparisons",
        },
        {
          stage: "action",
          goal: "Launch in NMKR Studio",
          cusoDoes: "Studio CTA",
        },
      ],
      questions: [],
      campaigns: [],
      improvements: [],
      proposals: [],
      beforeAfter: [],
      weeks: [],
      contentLanguage: "English",
    } as unknown as MarketingStrategyPlan,
    industryItems: nmkrIndustry,
    dailyNewsLines: [
      "[news-1] (2026-12-08) Cardano studios are increasingly adopting CIP-68 dynamic metadata for live ticketing and game inventory items.",
    ],
    competitorLines: [
      "Legacy NFT launchpads lock creators into $299-$999/mo retainers or force crypto-only checkout.",
    ],
    searchQueryLines: [
      'Keyword "cardano nft minting api" (900/mo)',
      'Keyword "sell nft with credit card" (1600/mo)',
    ],
    pastWinnerLines: [
      'x [Transparent Minting Economics] (3100 reach, 62 likes): "3% and 2 ADA per mint. $0 while your drop is still in staging."',
    ],
  },
];

export function getWorkbenchPreset(id: string): WorkbenchBrandPreset {
  return (
    WORKBENCH_PRESETS.find((preset) => preset.id === id) ??
    WORKBENCH_PRESETS[0]!
  );
}
