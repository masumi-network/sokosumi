import type {
  ChatRoomMessage,
  CmoOverview,
  CmoSubscriptionPlan,
} from "@sokosumi/core-client";

/** The overview's one Marketing strategy version, approved at `approvedAt` or a draft. */
export function cmoStrategyVersion(
  approvedAt: Date | null,
  updatedAt: Date = new Date("2026-10-01T09:02:00Z"),
): Pick<CmoOverview, "strategyVersion" | "strategyVersions" | "hiredAt"> {
  const version = {
    id: "strategy-1",
    projectId: "project-1",
    createdAt: updatedAt,
    updatedAt,
    authorSokoBotId: "bot-1",
    authorUserId: null,
    approvedAt,
    approvedByUserId: approvedAt ? "user-1" : null,
  };
  return {
    strategyVersion: version,
    strategyVersions: [version],
    hiredAt: approvedAt,
  };
}

/** Whole, typed CMO API values for tests; pass a patch for what a test is about. */
export const cmoStrategy: NonNullable<CmoOverview["strategy"]> = {
  month: "2026-10",
  summary: "Founder led LinkedIn posts that show the product working.",
  goals: ["More demo requests"],
  pillars: [{ name: "Product stories", share: 100 }],
  channels: [{ channel: "linkedin", cadence: "3 a week" }],
  calendar: [
    {
      id: "a",
      date: "2026-10-05",
      channel: "linkedin",
      title: "Why we built it",
      format: "post",
      status: "draft",
    },
  ],
  previews: [
    { kind: "post", channel: "linkedin", title: "Hello", body: "First post" },
    { kind: "ad", channel: "meta", title: "Try it", body: "Ad copy" },
  ],
};

const cmoPlan = (
  name: string,
  interval: CmoSubscriptionPlan["interval"],
  credits: number,
  dollars: number,
): CmoSubscriptionPlan => ({
  tier: name.toLowerCase(),
  name,
  interval,
  credits,
  priceAmount: dollars * 100,
  currency: "usd",
});

/** ADR 0068's CMO plans, as Core lists them: monthly first, each by credits. */
export const cmoPlans: CmoSubscriptionPlan[] = [
  cmoPlan("Starter", "month", 10_000, 200),
  cmoPlan("Growth", "month", 25_000, 500),
  cmoPlan("Scale", "month", 50_000, 1_000),
  cmoPlan("Starter", "year", 10_000, 2_000),
  cmoPlan("Growth", "year", 25_000, 5_000),
  cmoPlan("Scale", "year", 50_000, 10_000),
];

/** A Cuso nobody subscribed yet, with 40 credits to spend. */
export function cmoBilling(
  patch: Partial<CmoOverview["billing"]> = {},
): CmoOverview["billing"] {
  return {
    tier: null,
    interval: null,
    status: null,
    periodEnd: null,
    cancelAtPeriodEnd: false,
    pendingTier: null,
    availableCredits: 40,
    viewerCanManage: true,
    hasTesterCredits: false,
    maySkipSubscription: false,
    ...patch,
  };
}

export function cmoOverview(patch: Partial<CmoOverview> = {}): CmoOverview {
  return {
    businessName: "Acme",
    websiteUrl: "https://acme.io",
    organizationSlug: null,
    projectName: "CMO.xyz · Acme",
    workspaceId: "ws-1",
    sokoBotId: "bot-1",
    projectId: "project-1",
    roomId: "room-1",
    botStatus: "IDLE",
    learning: "done",
    work: null,
    activity: null,
    brandVisual: null,
    brandMedia: null,
    brandBrainConfirmedAt: null,
    projectLogo: null,
    presenterSet: false,
    upgrade: null,
    onboardingStep: "done",
    timeZone: "Europe/Berlin",
    emailAsks: { available: true, enabled: false, recoveryEmails: true },
    routines: [
      {
        key: "cmo-daily-run",
        name: "Daily marketing run",
        when: "Every day at 09:00",
        description: "Prepares what the calendar has due.",
        nextRunAt: null,
        timezone: "Europe/Berlin",
      },
    ],
    // Cuso may work unless a test pauses him.
    subscriptionActive: true,
    viewerCanApprove: true,
    brandBrain: {
      summary: "Acme sells rockets.",
      voice: { tone: "Direct", do: [], dont: [], examples: [] },
      audience: ["Founders"],
      products: [],
      competitors: [],
      channels: [],
    },
    brandBrainUpdatedAt: new Date("2026-10-01T09:01:00Z"),
    strategy: cmoStrategy,
    strategyShort: null,
    approvedStrategy: null,
    media: [],
    postRevisions: {},
    ...cmoStrategyVersion(null, new Date("2026-10-01T09:02:00Z")),
    updates: [],
    drafts: [],
    channels: [],
    upNext: [],
    connectChannelUrl: "http://web/social?projectId=project-1",
    tiktokEnabled: false,
    postingMode: "cuso",
    postsByHandPaused: false,
    adProviders: [],
    production: {
      state: "waiting",
      ready: 0,
      total: 0,
      written: 0,
      pictured: 0,
      needPictures: 0,
      finishedAt: null,
      pillars: null,
      level: "all_in",
      beyondPlan: [],
      parkedForChannel: [],
      withoutPicture: [],
      retryAt: null,
      writerFailed: false,
      floor: null,
    },
    measurement: [
      {
        provider: "google_analytics",
        name: "Google Analytics",
        measures: "Visits, where they come from and conversions",
        status: "connected",
      },
      {
        provider: "google_search_console",
        name: "Google Search Console",
        measures: "Searches, clicks and rankings",
        status: "none",
      },
      {
        provider: "shopify",
        name: "Shopify",
        measures: "Orders and revenue",
        status: "none",
      },
    ],
    mailingListSize: 0,
    comments: [],
    billing: cmoBilling(),
    posts: { draft: 2, scheduled: 1, published: 0, failed: 0 },
    createdAt: new Date("2026-10-01T09:00:00Z"),
    ...patch,
  };
}

/** A top-level message from Cuso in his room. */
export function cmoChatMessage(
  patch: Partial<ChatRoomMessage> = {},
): ChatRoomMessage {
  return {
    id: "m1",
    roomId: "room-1",
    parentMessageId: null,
    content: "Strategy is ready.",
    createdAt: new Date("2026-10-01T09:03:00Z"),
    deletedAt: null,
    editedAt: null,
    pinnedAt: null,
    sender: {
      type: "sokoBot",
      sokoBot: {
        id: "bot-1",
        name: "Cuso",
        caption: null,
        image: null,
        avatarSeed: null,
        ownerUserId: "user-1",
        scope: "project",
        sharedRoomId: null,
        presence: "online",
      },
    },
    mentions: [],
    reactions: [],
    threadReplyCount: 0,
    threadLastReplyAt: null,
    metadata: null,
    quote: null,
    membership: null,
    groupNameChange: null,
    unfurls: null,
    ...patch,
  };
}
