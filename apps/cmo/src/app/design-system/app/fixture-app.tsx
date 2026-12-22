"use client";

import type { CmoAuditAccess, CmoOverview } from "@sokosumi/core-client";
import { useRef, useState } from "react";
import { CmoApp, type CmoAppActions } from "../../../components/app/cmo-app";
import { splitChatPictures } from "../../../lib/chat-pictures";
import type { View } from "../../../lib/views";
import { cmoPlans } from "../../../test-fixtures/cmo";
import {
  loadFixturePictures,
  managedAdsOverview,
  previewAdAccount,
} from "./ads-fixture";
import { competitors, noCompetitors } from "./competitors-fixture";
import {
  busyOverview,
  byHandOverview,
  chat,
  messages,
  overview,
  PROPOSAL_STATES,
  type ProposalState,
  proposalOverview,
  quietOverview,
  searchBrief,
  seo,
} from "./fixtures";
import { newsletterFixture } from "./newsletter-fixture";
import {
  emptyTrendBreakouts,
  emptyTrendWatchlist,
  trendBreakouts,
  trendPostDetail,
  trendRefreshSummary,
  trendWatchlist,
} from "./trends-fixture";

/** What the owner sent here, by the address the message carries. */
const sentPictures = new Map<string, string>();

/** Actions that change nothing: every call hands the same overview back. */
export const fixtureActions: CmoAppActions = {
  // The same data every time, so the app's polling never changes the screen.
  loadApp: async () => ({ overview, messages, work: [] }),
  loadComments: async (options = {}) => {
    const all = overview.comments;
    const filtered = all.filter(
      (comment) =>
        (!options.network || comment.network === options.network) &&
        (!options.status || comment.status === options.status),
    );
    return {
      data: {
        comments: filtered,
        total: filtered.length,
        hasMore: false,
        nextCursor: null,
        networks: [...new Set(all.map((comment) => comment.network))].sort(),
      },
      error: null,
    };
  },
  loadChatWorkText: async () =>
    "## Three trends\n\n- Loyalty passes replace one-off drops\n- Brands mint on their own site\n- Buyers pay by card",
  loadChatWorkTable: async () => ({
    columns: ["Post", "Channel", "Status"],
    rows: Array.from({ length: 12 }, (_, index) => [
      `Launch post ${index + 1}`,
      index % 2 ? "LinkedIn" : "X",
      index < 4 ? "Made" : "Planned",
    ]),
    total: 12,
  }),
  // Hands the message back as Core would, after a moment, so the chat's
  // sending state shows; the next read leaves the fixture as it was.
  uploadChatPicture: async (name, picture) => {
    const url = `https://fixture.public.blob.vercel-storage.com/users/u-1/chats/01a0f500-0000-7000-8000-000000000001/${crypto.randomUUID()}.png`;
    sentPictures.set(url, `data:image/png;base64,${picture}`);
    return { picture: { name, url }, error: null };
  },
  sendMessage: async (content) => {
    await new Promise((resolve) => window.setTimeout(resolve, 1200));
    const { text, pictures } = splitChatPictures(content);
    return {
      id: `sent-${Date.now()}`,
      fromCuso: false,
      author: "Francis Luz",
      content: text,
      ...(pictures.length > 0
        ? {
            pictures: pictures.map(({ name, url }) => ({
              name,
              url: sentPictures.get(url) ?? url,
            })),
          }
        : {}),
      createdAt: new Date().toISOString(),
    };
  },
  changeChannel: async () => ({ url: null, error: null }),
  disconnectChannel: async () => ({ overview, error: null }),
  skipSubscription: async () => ({ error: null }),
  loadPieceText: async (id) =>
    overview.strategy?.calendar.find((entry) => entry.id === id)?.draft ?? null,
  updatePieceText: async () => ({ overview, error: null }),
  regenerateVisual: async () => ({ overview, error: null }),
  generateEntry: async () => ({ overview, error: null }),
  scheduleCommercial: async () => ({ overview, error: null }),
  loadResults: async (days = 90) => {
    const count = days === 30 ? 30 : 90;
    const end = new Date("2026-10-21T00:00:00Z");
    const cmoStart = "2026-09-21";
    const series = Array.from({ length: count }, (_, idx) => {
      const date = new Date(end.getTime() - (count - 1 - idx) * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const after = date >= cmoStart;
      const postDay = after ? idx % 2 === 0 : idx % 5 === 0;
      const step = after ? idx - (count - 31) : idx;
      return {
        date,
        posts: postDay ? (after ? 2 : 1) : 0,
        views: postDay
          ? after
            ? 1400 + Math.max(0, step) * 45
            : 420 + (idx % 4) * 60
          : null,
        reactions: postDay
          ? after
            ? 52 + Math.max(0, step) * 2
            : 14 + (idx % 3) * 4
          : null,
        clicks: postDay
          ? after
            ? 18 + (idx % 5) * 4
            : 4 + (idx % 2) * 2
          : null,
        followers:
          idx >= Math.max(0, count - 45)
            ? 1120 + Math.round((idx - Math.max(0, count - 45)) * 6.5)
            : null,
      };
    });
    return {
      windowDays: 28,
      cmoStartedAt: new Date("2026-09-21T09:00:00Z"),
      series,
      followers: {
        current: 1412,
        delta: 292,
        baseline: {
          total: 1120,
          observedAt: new Date("2026-09-20T00:00:00Z"),
          basis: "measured" as const,
        },
        byNetwork: [
          { provider: "linkedin", current: 860, delta: 180 },
          { provider: "x", current: 552, delta: 112 },
        ],
      },
      beforeAfter:
        count === 90
          ? {
              before: {
                days: 59,
                postsPerWeek: 1.4,
                avgViewsPerPost: 510,
                avgReactionsPerPost: 18,
                clicksPerWeek: 7.2,
              },
              after: {
                days: 31,
                postsPerWeek: 6.5,
                avgViewsPerPost: 2050,
                avgReactionsPerPost: 76,
                clicksPerWeek: 58.4,
              },
            }
          : null,
      social: {
        publishedPosts: 14,
        measuredPosts: 12,
        totalViews: 18420,
        totalReactions: 642,
        totalClicks: 215,
        byNetwork: [
          {
            provider: "linkedin",
            publishedPosts: 8,
            measuredPosts: 7,
            views: 11200,
            reactions: 390,
            clicks: 165,
          },
          {
            provider: "x",
            publishedPosts: 6,
            measuredPosts: 5,
            views: 7220,
            reactions: 252,
            clicks: 50,
          },
        ],
        topPosts: [
          {
            id: "p1",
            provider: "linkedin",
            title: "How we cut onboarding time in half",
            publishedAt: new Date("2026-10-18T09:00:00Z"),
            views: 4200,
            reactions: 148,
            clicks: 62,
          },
        ],
      },
      search: {
        from: "2026-09-23",
        to: "2026-10-21",
        clicks: 412,
        views: 9850,
        previousClicks: 310,
        previousViews: 7400,
        observedAt: new Date("2026-10-21T06:00:00Z"),
      },
    };
  },
  approveStrategy: async () => overview,
  requestStrategy: async () => ({ overview, error: null }),
  setAdBudget: async () => ({ overview, error: null }),
  revertUpdate: async () => overview,
  saveBrandBrain: async () => overview,
  retryLearning: async () => ({ overview, error: null }),
  pauseEntry: async () => overview,
  setChannelMode: async (channel, mode) => {
    const key = channel.toLowerCase();
    const strategy = overview.approvedStrategy ?? overview.strategy;
    if (!strategy) return { overview, error: null };
    const manual = new Set(
      (strategy.manualChannels ?? []).map((item) => item.toLowerCase()),
    );
    const dismissed = new Set(
      (strategy.dismissedChannels ?? []).map((item) => item.toLowerCase()),
    );
    manual.delete(key);
    dismissed.delete(key);
    if (mode === "manual") manual.add(key);
    if (mode === "dismissed") dismissed.add(key);
    const updatedStrategy = {
      ...strategy,
      manualChannels: [...manual],
      dismissedChannels: [...dismissed],
    };
    const parked = overview.production.parkedForChannel ?? [];
    const nextParked =
      mode === "parked"
        ? parked
        : parked.filter((id) => {
            const item = strategy.calendar.find((entry) => entry.id === id);
            return item?.channel.toLowerCase() !== key;
          });
    return {
      overview: {
        ...overview,
        strategy: updatedStrategy,
        approvedStrategy: overview.approvedStrategy ? updatedStrategy : null,
        production: {
          ...overview.production,
          parkedForChannel: nextParked,
        },
      },
      error: null,
    };
  },
  approveDraft: async () => ({ overview, error: null }),
  readTikTokCreator: async () => ({
    creator: {
      creator_nickname: "acme",
      privacy_level_options: ["PUBLIC_TO_EVERYONE"],
      comment_disabled: false,
      duet_disabled: false,
      stitch_disabled: false,
      max_video_post_duration_sec: 600,
    },
    error: null,
  }),
  declineDraft: async () => ({ overview, error: null }),
  editDraft: async () => ({ overview, error: null }),
  pictures: {
    loadPictures: loadFixturePictures,
  },
  competitors: {
    loadCompetitors: async () => competitors,
    addCompetitor: async () => ({ competitors, error: null }),
    updateCompetitor: async () => ({ competitors, error: null }),
    removeCompetitor: async () => ({ competitors, error: null }),
    addMoveToStrategy: async () => ({ competitors, error: null }),
  },
  trends: {
    loadWatchlist: async () => ({ watchlist: trendWatchlist, error: null }),
    discoverSources: async () => ({
      result: {
        added: 0,
        sources: trendWatchlist.sources,
        maxSources: trendWatchlist.maxSources,
        remainingSlots: trendWatchlist.remainingSlots,
      },
      error: null,
    }),
    addSource: async () => ({
      source: trendWatchlist.sources[0] ?? null,
      error: null,
    }),
    removeSource: async (sourceId) => ({ removedId: sourceId, error: null }),
    loadBreakouts: async (filters) => ({
      data: {
        risingFormats: filters.platform
          ? trendBreakouts.risingFormats.filter(
              (item) => item.platform === filters.platform,
            )
          : trendBreakouts.risingFormats,
        breakouts: filters.platform
          ? trendBreakouts.breakouts.filter(
              (item) => item.platform === filters.platform,
            )
          : trendBreakouts.breakouts,
      },
      error: null,
    }),
    loadPost: async () => ({ post: trendPostDetail, error: null }),
    refresh: async () => ({ summary: trendRefreshSummary, error: null }),
  },
  newsletter: {
    loadNewsletter: async () => newsletterFixture,
    saveSettings: async () => ({ state: newsletterFixture, error: null }),
    addSubscriber: async () => ({ state: newsletterFixture, error: null }),
    importSubscribers: async () => ({
      result: {
        imported: 12,
        pendingConfirmation: 0,
        skippedExisting: 2,
        skippedUnsubscribed: 0,
        skippedBounced: 0,
        invalid: [],
      },
      state: newsletterFixture,
      error: null,
    }),
    createIssue: async () => ({ state: newsletterFixture, error: null }),
    updateIssue: async () => ({ state: newsletterFixture, error: null }),
    sendIssue: async () => ({ state: newsletterFixture, error: null }),
    sendTestIssue: async () => ({ sentTo: "francis@acme.io", error: null }),
    cancelIssue: async () => ({ state: newsletterFixture, error: null }),
    setSendingDomain: async () => ({ state: newsletterFixture, error: null }),
    verifySendingDomain: async () => ({
      state: newsletterFixture,
      error: null,
    }),
  },
  connectChannel: async () => ({ url: null, error: null }),
  connectMeasurement: async () => ({ url: null, error: null }),
  connectAds: async () => ({ url: null, error: null }),
  launchAd: async () => ({ overview, error: null }),
  createMetaCampaign: async () => ({ overview, error: null }),
  setAdCampaignStatus: async () => ({ overview, error: null }),
  loadAdCampaigns: async () => [
    {
      account: {
        id: "acc-1",
        name: "Acme Ads",
        provider: "google_ads",
        currency: "EUR",
      },
      campaigns: [
        {
          id: "camp-1",
          name: "Acme trial, search",
          status: "ACTIVE",
          objective: null,
          dailyBudget: 7,
          spend: 48.2,
          impressions: 5200,
          clicks: 140,
          ctr: 0.027,
          cpc: 0.34,
          conversions: 6,
        },
      ],
      failed: false,
    },
    {
      account: {
        id: "acc-meta",
        name: "Acme GmbH",
        provider: "meta_ads",
        currency: "EUR",
        monthlyBudget: 300,
      },
      campaigns: [],
      failed: false,
    },
  ],
  setMetaAdBudget: async () => ({ overview, error: null }),
  // Both would leave the preview.
  startOver: async () => null,
  setTimeZone: async () => null,
  setEmailAsks: async () => null,
  setRecoveryEmails: async () => null,
  setPresenter: async () => ({ error: null }),
  clearPresenter: async () => ({ error: null }),
  updateVideoSettings: async () => ({ overview, error: null }),
  markUpgradeSeen: async () => undefined,
  startTopUp: async () => ({ url: null, error: null }),
  subscribe: async () => ({ url: null, error: null }),
  changePlan: async () => ({ change: null, error: null }),
  openPortal: async () => ({ url: null, error: null }),
  loadReferral: async () => ({
    referral: {
      referralCode: "cmo_demo1234",
      shareUrl: "https://www.cmo.xyz/pricing?ref=cmo_demo1234",
      referralsCount: 3,
      rewardedCount: 1,
    },
    error: null,
  }),
  signOut: async () => {},
  loadSeo: async () => seo,
  searchKeywords: async () => ({
    search: seo.keywordSearches[0] ?? null,
    error: null,
  }),
  setSeoSuggestionStatus: async () => null,
  setSeoSuggestionText: async () => null,
  setSiteBuilder: async () => null,
  sendSeoChangesToBuilder: async () => null,
  markLandingPageLive: async () => ({ note: null, error: null }),
  askCusoForArticles: async () => null,
};

/** The signed-in app on one page, over fixture data, for looking at without Core. */
interface FixtureAppProps {
  view: View;
  /**
   * Competitors: the page with nobody watched yet, or still loading.
   * blocked: the month could not start, and a message does not send.
   * paused: the owner asked Cuso in chat to stop making posts.
   * stuck: the day's runs ended with the month half made.
   * stopped: Core's writer used every try and does not try again.
   * almost: stopped with all but one post made, in this month.
   * busy: a full month, five or six posts a day.
   * quiet: no posts yet, nothing that needs the owner, a long business name.
   * upgraded: Cuso was just moved onto a newer version.
   * noted: the CMO.xyz team left the members a note.
   * by-hand: the owner posts the day himself, nothing connected.
   * by-hand-paused: the same, after a week with nothing marked posted.
   * proposal…: the chat's strategy card in each of its states.
   */
  state?:
    | "by-hand"
    | "by-hand-paused"
    | "by-hand"
    | "empty"
    | "loading"
    | "blocked"
    | "paused"
    | "stuck"
    | "stopped"
    | "almost"
    | "unread"
    | "busy"
    | "quiet"
    | "upgraded"
    | "noted"
    | "planning"
    | ProposalState;
}

const loadCompetitorsForever = () => new Promise<null>(() => {});

/** Ticks a fixture post Posted, or takes it back, as Core does. */
function markFixturePosted(
  base: CmoOverview,
  postId: string,
  posted: boolean,
  url?: string | null,
): CmoOverview {
  const strategy = base.approvedStrategy;
  if (!strategy) return base;
  const calendar = strategy.calendar.map((item) =>
    item.socialPostId === postId
      ? {
          ...item,
          status: posted ? ("published" as const) : ("draft" as const),
          postedBy: posted ? ("owner" as const) : undefined,
          publishedUrl: posted ? (url ?? item.publishedUrl) : undefined,
        }
      : item,
  );
  const next = { ...strategy, calendar };
  return { ...base, strategy: next, approvedStrategy: next };
}

/**
 * The plan moved into this month with one more post: ten count, nine made,
 * one still an idea due today.
 */
function almostMade(
  overview: CmoOverview,
): Pick<CmoOverview, "strategy" | "approvedStrategy"> {
  const today = new Date().toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const move = (plan: CmoOverview["strategy"]) => {
    if (!plan) return plan;
    const calendar = plan.calendar.map((item) =>
      item.id === "e20-linkedin"
        ? { ...item, date: today, status: "idea" as const }
        : {
            ...item,
            date: `${month}${item.date.slice(7)}`,
            status: "scheduled" as const,
          },
    );
    const first = calendar[0];
    const extra = first && {
      ...first,
      id: "e3-linkedin",
      socialPostId: "e3-linkedin",
      date: `${month}-03`,
    };
    return { ...plan, calendar: extra ? [...calendar, extra] : calendar };
  };
  return {
    strategy: move(overview.strategy),
    approvedStrategy: move(overview.approvedStrategy),
  };
}
const loadNoCompetitors = async () => noCompetitors;

export function FixtureApp({ view, state }: FixtureAppProps) {
  const [handOverview, setHandOverview] = useState(() => ({
    ...byHandOverview(),
    postsByHandPaused: state === "by-hand-paused",
  }));
  const [audit, setAudit] = useState<CmoAuditAccess>(
    state === "empty" ? "public" : "both",
  );
  const [chatUnreadCount, setUnread] = useState(state === "unread" ? 1 : 0);
  const [connected, setConnected] = useState<string[]>([]);
  const previewGoogle = view === "seo" && state === "empty";
  const [managedGoogleAds] = useState(previewAdAccount);
  const [advertising, setAdvertising] = useState(managedAdsOverview);
  const campaignStatus = useRef<"ACTIVE" | "PAUSED">("ACTIVE");
  const showAds = ["ads", "budget", "pictures", "calendar", "results"].includes(
    view,
  );
  const proposal = PROPOSAL_STATES.find((known) => known === state);
  const shown = proposal
    ? { overview: proposalOverview(proposal), messages }
    : state === "by-hand" || state === "by-hand-paused"
      ? { overview: handOverview, messages }
      : state === "quiet"
        ? { overview: quietOverview, messages }
        : view === "chat"
          ? chat
          : {
              overview:
                state === "busy"
                  ? busyOverview
                  : showAds
                    ? advertising
                    : overview,
              messages,
            };
  const data =
    state === "blocked"
      ? {
          ...shown,
          overview: {
            ...shown.overview,
            production: {
              ...shown.overview.production,
              state: "blocked" as const,
              ready: 0,
              written: 0,
              pictured: 0,
            },
          },
        }
      : state === "paused"
        ? {
            ...shown,
            overview: {
              ...shown.overview,
              production: {
                ...shown.overview.production,
                state: "paused" as const,
              },
            },
          }
        : state === "stuck" || state === "stopped" || state === "almost"
          ? {
              ...shown,
              overview: {
                ...shown.overview,
                // Nothing else needs the owner, so the stopped month leads.
                drafts: [],
                ...(state === "almost" ? almostMade(shown.overview) : {}),
                channels: [
                  ...shown.overview.channels,
                  ...shown.overview.channels.slice(0, 1).map((channel) => ({
                    ...channel,
                    id: "facebook",
                    provider: "facebook" as const,
                  })),
                ],
                production: {
                  ...shown.overview.production,
                  state: "stuck" as const,
                  ...(state === "stopped"
                    ? { writerFailed: true, retryAt: null }
                    : {
                        retryAt: new Date(
                          Date.now() + 3 * 60 * 60 * 1_000,
                        ).toISOString(),
                      }),
                },
              },
            }
          : state === "planning"
            ? {
                ...shown,
                overview: {
                  ...shown.overview,
                  // cmo-v22 right after payment: Core plans the month.
                  production: {
                    ...shown.overview.production,
                    state: "planning" as const,
                    ready: 0,
                    written: 0,
                    pictured: 0,
                    floor: { promised: 216, made: 0 },
                  },
                },
              }
            : state === "upgraded"
              ? {
                  ...shown,
                  overview: {
                    ...shown.overview,
                    upgrade: {
                      versionId: "cmo-v15",
                      lines: [
                        "Your strategy and Cuso's messages now use plain words, without marketing jargon.",
                        "More posts on the networks that suit your business, at the pace each one likes.",
                        "Short videos, each made once and shared on TikTok, Instagram Reels and YouTube Shorts.",
                      ],
                    },
                  },
                }
              : state === "noted"
                ? {
                    ...shown,
                    overview: {
                      ...shown.overview,
                      upgrade: {
                        versionId: "note:1",
                        title: "We updated your plan",
                        lines: [
                          "Your notes are in it now: the rebrand, your 10 years and all the ways to buy.",
                          "We approved it for you, so Cuso is already making your posts.",
                          "Nothing goes out until you connect an account.",
                        ],
                      },
                    },
                  }
                : shown;
  const shownOverview = previewGoogle
    ? {
        ...data.overview,
        measurement: data.overview.measurement.map((source) =>
          source.provider === "shopify"
            ? source
            : {
                ...source,
                status: connected.includes(source.provider)
                  ? ("connected" as const)
                  : ("none" as const),
              },
        ),
      }
    : { ...data.overview, chatUnreadCount, chatRoomRevision: "fixture" };
  const disconnectedIdsRef = useRef<Set<string>>(new Set());
  const applyDisconnected = (base: CmoOverview): CmoOverview =>
    disconnectedIdsRef.current.size === 0
      ? base
      : {
          ...base,
          channels: base.channels.map((channel) =>
            disconnectedIdsRef.current.has(channel.id)
              ? { ...channel, status: "DISCONNECTED" }
              : channel,
          ),
        };
  // One function per state, so the watch list loads once, not on every render.
  const loadCompetitors =
    state === "loading"
      ? loadCompetitorsForever
      : state === "empty"
        ? loadNoCompetitors
        : fixtureActions.competitors.loadCompetitors;
  const loadTrendWatchlist =
    state === "loading"
      ? () => new Promise<never>(() => {})
      : async () => ({
          watchlist: state === "empty" ? emptyTrendWatchlist : trendWatchlist,
          error: null,
        });
  const loadTrendBreakouts =
    state === "loading"
      ? () => new Promise<never>(() => {})
      : state === "empty"
        ? async () => ({ data: emptyTrendBreakouts, error: null })
        : fixtureActions.trends.loadBreakouts;
  return (
    <>
      <CmoApp
        // Its own address, so a reload stays on the fixture, not the signed-in page.
        pathBase="/design-system/app"
        key={connected.join(",")}
        overview={shownOverview}
        messages={data.messages}
        work={chat.work}
        name="Francis Luz"
        email="francis@acme.io"
        // The quiet state shows an account with its own picture.
        image={state === "quiet" ? "/apple-icon.png" : null}
        initialView={view}
        plans={cmoPlans}
        mayHire
        actions={{
          ...fixtureActions,
          markPosted: async (postId, posted, url) => {
            const next = markFixturePosted(handOverview, postId, posted, url);
            setHandOverview(next);
            return { overview: next, error: null };
          },
          setPostingMode: async (mode) => {
            const next = {
              ...handOverview,
              postingMode: mode,
              postsByHandPaused: false,
            };
            setHandOverview(next);
            return { overview: next, error: null };
          },
          managedGoogleAds,
          setAdBudget: async (monthly) => {
            const { strategy, strategyVersion } = shownOverview;
            if (!strategy?.ads || !strategyVersion)
              return { overview: null, error: "No strategy yet." };
            const next = {
              ...shownOverview,
              strategy: {
                ...strategy,
                ads: { ...strategy.ads, monthly, currency: "USD" },
              },
              strategyVersion: {
                ...strategyVersion,
                approvedAt: null,
                approvedByUserId: null,
              },
            };
            setAdvertising(next);
            return { overview: next, error: null };
          },
          launchAd: async () => ({
            overview: null,
            error: "Preview only. No ad was launched.",
          }),
          setAdCampaignStatus: async ({ status }) => {
            campaignStatus.current = status;
            return { overview: shownOverview, error: null };
          },
          loadAdCampaigns: async (range) => {
            const accounts = await fixtureActions.loadAdCampaigns(range);
            for (const { campaigns } of accounts) {
              for (const campaign of campaigns)
                campaign.status = campaignStatus.current;
            }
            return accounts;
          },
          loadSeo: async () => ({
            ...seo,
            brief: searchBrief,
            googleAuditAccess: audit,
          }),
          setAuditAccess: async (access) => {
            setAudit(access);
            return null;
          },
          ...(previewGoogle
            ? {
                loadSeo: async () =>
                  connected.includes("google_search_console")
                    ? { ...seo, brief: searchBrief, googleAuditAccess: audit }
                    : {
                        ...seo,
                        searchConsole: {
                          status: "not_connected" as const,
                          property: null,
                          from: null,
                          to: null,
                          observedAt: null,
                          totals: null,
                          previousTotals: null,
                          nearFirstPage: [],
                          lowClickRate: [],
                        },
                      },
                connectMeasurement: async (provider, from, both, choice) => {
                  if (choice && from === "seo") setAudit(choice);
                  if (from === "seo")
                    setConnected([
                      ...connected,
                      provider,
                      ...(both ? ["google_search_console"] : []),
                    ]);
                  return { url: null, error: null };
                },
              }
            : {}),
          markChatRead: async () => {
            setUnread(0);
            return true;
          },
          loadApp: async () => ({
            ...data,
            overview: applyDisconnected(shownOverview),
            work: chat.work,
          }),
          disconnectChannel: async (socialConnectionId) => {
            disconnectedIdsRef.current.add(socialConnectionId);
            return { overview: applyDisconnected(data.overview), error: null };
          },
          ...(state === "blocked"
            ? {
                sendMessage: async () => {
                  throw new Error("Could not send the message");
                },
              }
            : {}),
          competitors: { ...fixtureActions.competitors, loadCompetitors },
          trends: {
            ...fixtureActions.trends,
            loadWatchlist: loadTrendWatchlist,
            loadBreakouts: loadTrendBreakouts,
          },
        }}
      />
    </>
  );
}
