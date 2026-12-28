"use client";

import type {
  LoadCommentsOptions,
  LoadCommentsResult,
} from "../../app/cmo-actions";
import {
  AddPicturesButton,
  MessagePictures,
  PickedPictures,
  type UploadChatPicture,
  useComposerPictures,
} from "./composer-pictures";
import { PublishingStatus } from "./publishing-status";
import type { SeoActions } from "./seo-page";
import "../onboarding/onboarding.css";

import type {
  CmoOverview,
  CmoResults,
  CmoSubscriptionPlan,
} from "@sokosumi/core-client";
import { usePreloadWhenIdle } from "@sokosumi/lazy-chunk";
import { withoutSokosumiLinks } from "@sokosumi/utils";
import { ArrowUp, CalendarDays, Gift } from "lucide-react";
import { useCallback, useRef, useState, useTransition } from "react";
import { useAnalytics, useAppEvents } from "../../hooks/effects/use-analytics";
import { useChatUnread } from "../../hooks/effects/use-chat-unread";
import { useCmoAppInitialUrl } from "../../hooks/effects/use-cmo-app-initial-url";
import { useEventListener } from "../../hooks/effects/use-event-listener";
import { useInterval } from "../../hooks/effects/use-interval";
import { useLatestRef } from "../../hooks/effects/use-latest-ref";
import { useScrollIntoViewWhen } from "../../hooks/effects/use-scroll-into-view-when";
import { useSuggestRoom } from "../../hooks/effects/use-suggest-room";
import { useChatDocked } from "../../hooks/use-chat-docked";
import { AGENT_NAME } from "../../lib/agent";
import { isSocialProvider } from "../../lib/calendar";
import { changeIdeas } from "../../lib/change-ideas";
import type { CusoMessage } from "../../lib/chat-messages";
import { MAX_CHAT_PICTURES, pictureMarkdown } from "../../lib/chat-pictures";
import {
  CHAT_WORK_NOUN,
  type ChatTable,
  type ChatWork,
  isMedia,
} from "../../lib/chat-work";
import type {
  CmoCommercial,
  ScheduleCommercialInput,
} from "../../lib/commercials";
import { type PolledOverview, withHeldMonth } from "../../lib/month";
import type { NewsletterActions } from "../../lib/newsletter";
import { type PageContext, pageContext } from "../../lib/page-context";
import { pageLead } from "../../lib/page-lead";
import {
  monthStatus,
  productionShare,
  productionSteps,
  stoppedNote,
  withoutPictureLine,
} from "../../lib/production";
import { bounceControl, withPageTurn } from "../../lib/scoped-transition";
import { strategyApproved } from "../../lib/strategy";
import { buildThread, type ThreadItem } from "../../lib/thread";
import { monthMade, todayAttention } from "../../lib/today";
import type { TrendActions } from "../../lib/trends";
import { pagePath, type View, viewAtPath } from "../../lib/views";
import {
  type AdActions,
  MetaAdControl,
  SearchAdControl,
  WeeklySearch,
} from "../ads";
import type { SetChannelMode, SetPostingMode } from "../channel-review";
import { ChunkBoundary } from "../chunk-boundary";
import { CusoFace } from "../cuso";
import { HowIGotHere, Working } from "../cuso-trace";
import { LocalStamp } from "../local-day";
import { MonthProgressStrip } from "../month-progress-status";
import { StatusText } from "../status";
import { type StartTopUp, skipOffer, TopUpButton, topUpOffer } from "../top-up";
import { BrandIdentity } from "./brand-menu";
import {
  BrandBrainCard,
  type CardActions,
  CompetitorWeekCard,
  ConnectCard,
  LearningCard,
  StrategyCard,
  UpdateCard,
} from "./cards";
import type { ConnectChannel, DisconnectChannel } from "./channels-page";
import { ChatDock } from "./chat-dock";
import { MadeInChat } from "./chat-work";
import type { CompetitorActions } from "./competitors-page";
import { ConnectAgentDialog } from "./connect-agent-card";
import { monthSpendSummary } from "./credits-card";
import type { DraftActions, DraftResult, TikTokSettings } from "./draft-post";
import { GlobalSearch } from "./global-search";
import { MessageText } from "./message-text";
import { PageLead } from "./page-lead";
import { cmoPause, PausedBanner } from "./paused";
import type { PictureActions } from "./pictures-page";
import {
  type Section,
  SettingsLayout,
  settingsSection,
} from "./settings-layout";
import {
  type LoadReferral,
  type ReferralInfo,
  ShareDialog,
} from "./share-dialog";
import { Sidebar } from "./sidebar";
import { type ChangePlan, type OpenPortal } from "./subscription-card";
import { PhoneAccount, TabBar } from "./tab-bar";
import { TodayPage } from "./today-page";
import { UpgradeNotice } from "./upgrade-notice";
import {
  AdsPage,
  BrandBrainPage,
  CalendarPage,
  ChannelsPage,
  CompetitorsPage,
  NewsletterPage,
  PicturesPage,
  preloadView,
  preloadViewsInTurn,
  ResultsLead,
  ResultsPage,
  SeoPage,
  SettingsPage,
  StrategyPage,
  TrendsPage,
  VIEW_CHUNKS,
  viewReady,
} from "./view-chunks";
import { CmoPathBaseContext, CmoProjectIdContext } from "./view-link";

export interface CmoAppActions extends AdActions, SeoActions {
  /**
   * Lightweight shell poll + conditional slice fetches. Leaves heavy slices out
   * while the page holds matching revision tokens, and skips chat-work/messages
   * off the chat tab.
   */
  loadApp: (options?: {
    view?: View;
    calendarRevision?: string;
    updatesRevision?: string;
    brandBrainUpdatedAt?: string | null;
  }) => Promise<{
    overview: PolledOverview | null;
    messages?: CusoMessage[];
    work?: ChatWork[];
  }>;
  markChatRead?: (revision: string) => Promise<boolean>;
  /** Paginated handled comments across all connected channels. */
  loadComments?: (options?: LoadCommentsOptions) => Promise<LoadCommentsResult>;
  /** The full words of a file Cuso wrote or of work he handed on. */
  loadChatWorkText: (id: string) => Promise<string | null>;
  /** All the rows of a table Cuso made or filled. */
  loadChatWorkTable: (id: string) => Promise<ChatTable | null>;
  /** The message as Core stored it, or null when it handed nothing back. */
  sendMessage: (
    content: string,
    page?: PageContext | null,
  ) => Promise<CusoMessage | null>;
  /** Keeps a picture the owner is about to send with a message. */
  uploadChatPicture?: UploadChatPicture;
  /** The words of a piece kept in the owner's Files. */
  loadPieceText: (entryId: string) => Promise<string | null>;
  /** Saves the owner's edits to a non-social piece kept in Files. */
  updatePieceText?: (
    entryId: string,
    text: string,
  ) => Promise<{ overview: CmoOverview | null; error: string | null }>;
  /** Queues a fresh picture or video for one unsent calendar piece. */
  regenerateVisual?: (
    entryId: string,
    feedback?: string,
  ) => Promise<{ overview: CmoOverview | null; error: string | null }>;
  /** Pulls a planned Day 8+ calendar piece into immediate production. */
  generateEntry?: (
    entryId: string,
  ) => Promise<{ overview: CmoOverview | null; error: string | null }>;
  loadCommercial?: (jobId: string) => Promise<CmoCommercial | null>;
  retryCommercial?: (
    jobId: string,
  ) => Promise<{ replacementId: string | null; error: string | null }>;
  /** Schedules a completed weekly commercial video onto connected channels. */
  scheduleCommercial?: (
    jobId: string,
    input: ScheduleCommercialInput,
  ) => Promise<{ overview: CmoOverview | null; error: string | null }>;
  /** The Results ROI summary and 30/90-day daily trend series (social stats + cached Search Console). */
  loadResults?: (days?: 30 | 90) => Promise<CmoResults | null>;
  approveStrategy: (versionId?: string) => Promise<CmoOverview>;
  /** A whole new strategy, written as a new hire's first one. */
  requestStrategy: () => Promise<{
    overview: CmoOverview | null;
    error: string | null;
  }>;
  /** Returns a public read-only link for sharing the current strategy. */
  shareStrategy?: () => Promise<{
    shareUrl: string | null;
    error: string | null;
  }>;
  /** The owner's own monthly ad budget; Cuso re-plans around it. */
  setAdBudget: (
    monthly: number,
  ) => Promise<{ overview: CmoOverview | null; error: string | null }>;
  revertUpdate: (id: string) => Promise<CmoOverview>;
  saveBrandBrain: (
    brandBrain: NonNullable<CmoOverview["brandBrain"]>,
  ) => Promise<CmoOverview>;
  retryLearning: () => Promise<{
    overview: CmoOverview;
    error: string | null;
  }>;
  pauseEntry: (id: string) => Promise<CmoOverview>;
  retryFirstComment?: (id: string, revision: number) => Promise<DraftResult>;
  /** Sets how an unconnected social channel produces posts: manual, dismissed, or parked. */
  setChannelMode?: SetChannelMode;
  /** Who posts: Cuso, or the owner by hand while nothing is connected. */
  setPostingMode?: SetPostingMode;
  /** Marks a post the owner put up himself as posted, or takes it back. */
  markPosted?: (
    postId: string,
    posted: boolean,
    url?: string | null,
  ) => Promise<{ overview: CmoOverview | null; error: string | null }>;
  /** Approve, decline or rewrite a post Cuso made outside the month. */
  approveDraft: (
    postId: string,
    revision: number,
    tikTokSettings?: TikTokSettings,
  ) => Promise<DraftResult>;
  readTikTokCreator: DraftActions["tikTokCreator"];
  declineDraft: (postId: string, revision: number) => Promise<DraftResult>;
  editDraft: (
    postId: string,
    revision: number,
    text: string,
  ) => Promise<DraftResult>;
  competitors: CompetitorActions;
  trends: TrendActions;
  newsletter?: NewsletterActions;
  pictures: PictureActions;
  connectChannel: ConnectChannel;
  /** Signs in again to put another account in a connection's place. */
  changeChannel?: (socialConnectionId: string) => ReturnType<ConnectChannel>;
  /** Disconnects a connected social account from this Cuso's Project. */
  disconnectChannel?: DisconnectChannel;
  connectMeasurement: (
    provider: CmoOverview["measurement"][number]["provider"],
    from: "app" | "seo" | "channels",
    alsoSearchConsole?: boolean,
    audit?: "both" | "search_console",
  ) => Promise<{ url: string | null; error: string | null }>;
  /** Archives this Cuso and opens the hiring form; a refusal comes back as text. */
  startOver: () => Promise<string | null>;
  /** Platform admin in-place restart; a refusal comes back as text. */
  adminRestart?: () => Promise<string | null>;
  /** Moves Cuso's routines to this time zone; a refusal comes back as text. */
  setTimeZone: (timeZone: string) => Promise<string | null>;
  /** Turns this member's asks by email on or off; a refusal comes back as text. */
  setEmailAsks: (enabled: boolean) => Promise<string | null>;
  /** Turns this person's reminders about unfinished steps on or off; a refusal comes back as text. */
  setRecoveryEmails: (enabled: boolean) => Promise<string | null>;
  /** Uploads the owner's consented selfie to front talking videos. */
  setPresenter?: (photo: string) => Promise<{ error: string | null }>;
  /** Removes the owner's presenter photo so stock presenters speak again. */
  clearPresenter?: () => Promise<{ error: string | null }>;
  /** Saves talking/short video settings (music, B-roll, defaults). */
  updateVideoSettings?: (
    settings: Partial<NonNullable<CmoOverview["videoSettings"]>>,
  ) => Promise<{ overview: CmoOverview | null; error: string | null }>;
  /** The member closed the dialog that says what Cuso's newer version changed. */
  markUpgradeSeen: (versionId: string) => Promise<void>;
  /** Starts the checkout for a Project top-up of this Cuso. */
  startTopUp: StartTopUp;
  /** Starts the CMO plan checkout, for a paused Cuso or from Settings. */
  subscribe: StartTopUp;
  /** A tester continues without a subscription; a refusal comes back as text. */
  skipSubscription: () => Promise<{ error: string | null }>;
  loadPlans?: () => Promise<CmoSubscriptionPlan[] | null>;
  /** Owners and admins: another tier of the interval, and Polar's portal. */
  changePlan: ChangePlan;
  openPortal: OpenPortal;
  loadReferral?: LoadReferral;
  signOut: () => Promise<void>;
}

interface CmoAppProps {
  viewerId?: string;
  overview: CmoOverview;
  /** Names the month `overview` carries, so the first poll can leave it out. */
  monthRevision?: string;
  messages: CusoMessage[];
  /** The pictures, videos and voice-overs Cuso started in the chat. */
  work?: ChatWork[];
  name: string;
  email: string;
  /** The account's picture, when it has one. */
  image?: string | null;
  /** Where a redirect (a channel connection) returns to. */
  initialView?: View;
  /** Optional Calendar entry or commercial focus id from URL query. */
  initialFocusEntry?: string | null;
  /** A post to open on Today, from the link on the owner's phone. */
  initialPostId?: string | null;
  /** Why the channel connection that sent the founder back did not finish. */
  connectError?: string | null;
  /** The channel connection that sent the founder back finished. */
  connectNotice?: string | null;
  /** Why the ad-account connection that sent the founder back did not finish. */
  adsError?: string | null;
  /** Why the measurement connection that sent the founder back did not finish. */
  measureError?: string | null;
  /** The CMO plans, for Settings' plan change; empty unless the viewer manages billing. */
  plans?: CmoSubscriptionPlan[] | null;
  /** The person has another Cuso, for the sidebar's "Your Cusos". */
  manyCusos?: boolean;
  /** The person may hire another Cuso (CMO is invite-only for now). */
  mayHire?: boolean;
  actions: CmoAppActions;
  /** The route the app runs under when not its own (the design-system fixture), so its address and a reload stay there. */
  pathBase?: string;
}

/**
 * Cuso is paused because the credits ran out; the top-up is offered when
 * this Cuso may have one.
 */
export function OutOfCreditsBanner({ topUp }: { topUp: StartTopUp | null }) {
  return (
    <div className="banner" role="status">
      <span className="sw" aria-hidden="true" />
      <b>{AGENT_NAME} is paused: out of credits.</b>
      {topUp ? (
        <>
          <span className="muted">Scheduled work waits until you top up.</span>
          <span className="sp" />
          <TopUpButton startTopUp={topUp} />
        </>
      ) : null}
    </div>
  );
}

/** How long Cuso's working row waits for him after a send, then gives up. */
const REPLY_WAIT_MS = 60_000;
const POLL_MS = 4_000;

const INLINE = /(\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\s]+\))/g;
const LINK = /^\[([^\]\n]+)\]\(([^)\s]+)\)$/;

/**
 * Cuso and Core write Markdown: `**bold**` and `[label](url)` read badly raw.
 * CMO never opens Sokosumi: a link into it (a relative route such as
 * `/social?postId=…`, or its web address) shows as its words alone.
 */
export function renderInline(
  text: string,
  webOrigin: string,
): React.ReactNode[] {
  return inlineParts(withoutSokosumiLinks(text, webOrigin));
}

function inlineParts(text: string): React.ReactNode[] {
  return text.split(INLINE).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={index}>{inlineParts(part.slice(2, -2))}</strong>;
    }
    const link = LINK.exec(part);
    if (link?.[1] && link[2]) {
      const href = URL.parse(link[2]);
      if (href?.protocol !== "https:" && href?.protocol !== "http:") {
        return link[1];
      }
      return (
        <a key={index} href={href.toString()} target="_blank" rel="noreferrer">
          {link[1]}
        </a>
      );
    }
    return part;
  });
}

/** Sokosumi's web origin, from the connect link Core already builds. */
export function webOriginOf(overview: CmoOverview): string {
  return new URL(overview.connectChannelUrl).origin;
}

export const MARKETING_COUNCIL_STRATEGY_PROMPT =
  "Convene the marketing council to stress-test our current strategy. Seat the advisors who disagree most, map where they agree and disagree, and recommend the sharpest changes before editing anything.";

/** Starter replies for the moment the owner is in. */
function suggestions(overview: CmoOverview): string[] {
  if (overview.strategy && !strategyApproved(overview)) {
    return [
      ...changeIdeas(overview).slice(0, 2),
      "Ask the marketing council to stress-test this strategy",
    ];
  }
  if (strategyApproved(overview)) {
    return [
      "Announce our new product tomorrow",
      "Ask the marketing council to stress-test our strategy",
      "What worked best?",
    ];
  }
  return [];
}

export function CmoApp({
  viewerId,
  overview: initialOverview,
  monthRevision: initialMonthRevision,
  messages: initialMessages,
  work: initialWork = [],
  name,
  email,
  image = null,
  initialView = "today",
  initialFocusEntry = null,
  initialPostId = null,
  connectError = null,
  connectNotice = null,
  adsError = null,
  measureError = null,
  plans = [],
  manyCusos = false,
  mayHire = false,
  actions: untracked,
  pathBase,
}: CmoAppProps) {
  // The chat floats over every page; /chat shows it as a page of its own,
  // with Today behind it.
  const startView: View = initialView === "chat" ? "today" : initialView;
  const [chatOpen, setChatOpen] = useState(initialView === "chat");
  const [topicId, setTopicId] = useState<string | null>(null);
  // The chat as a full page beside the sidebar (/chat): the sidebar's chat
  // row is current, and any page picked shows that page.
  // Keep the last presentation through close so a page never animates out as a panel.
  const [chatPage, setChatPage] = useState(initialView === "chat");
  const chatFull = chatOpen && chatPage;
  // Read by the poll, outside React's render: set with the state.
  const chatOpenRef = useRef(chatOpen);
  // Docked: the open chat takes a column beside the page, saved per browser.
  const [chatDocked, setChatDocked] = useChatDocked();
  const [overview, setRenderedOverview] = useState(initialOverview);
  useAnalytics(overview);
  usePreloadWhenIdle(preloadViewsInTurn);
  const actions = useAppEvents(untracked, overview);
  const [messages, setMessages] = useState(initialMessages);
  const [work, setWork] = useState(initialWork);
  const [nav, setNav] = useState({
    view: startView as View,
    connectError,
    connectNotice,
    adsError,
    measureError,
  });
  const { view } = nav;
  const [settingsHash, setSettingsHash] = useState("");
  const requested = settingsSection(settingsHash);
  const section =
    view === "channels"
      ? "channels"
      : requested === "notifications" && !overview.emailAsks.available
        ? "account"
        : requested;
  const [searchOpen, setSearchOpen] = useState(false);
  const [chatSearch, setChatSearch] = useState<"loading" | "ready" | "failed">(
    "ready",
  );
  const { count, read: rememberRead } = useChatUnread(overview, viewerId);
  const unread = chatOpen ? 0 : count;
  const searchOpenRef = useLatestRef(searchOpen);
  const [focusRequest, setFocusRequest] = useState(0);
  const [chatTarget, setChatTarget] = useState<{ id: string } | null>(null);

  // Leaving the landing view consumes its one-shot OAuth return notice so
  // returning later on the clean URL does not show it again.
  const selectView = useCallback((next: View) => {
    setNav((current) =>
      current.view === next
        ? current
        : {
            view: next,
            connectError:
              current.view === "channels" ? null : current.connectError,
            connectNotice:
              current.view === "channels" ? null : current.connectNotice,
            adsError: current.view === "channels" ? null : current.adsError,
            measureError:
              current.view === "results" ||
              current.view === "channels" ||
              current.view === "seo"
                ? null
                : current.measureError,
          },
    );
  }, []);
  const [focusEntry, setFocusEntry] = useState<string | null>(
    initialFocusEntry,
  );
  // Each page has its own address, so reload, Back and new tabs land on it.
  // The page the owner asked for last: a slower page asked for earlier never
  // opens over it.
  const wanted = useRef<View>(startView);
  // A page whose chunk is in opens in this pass. One still loading keeps the
  // page on screen, and its address, until it is in, so a press never shows
  // an empty frame; a chunk that failed opens the page on its Try again.
  const whenReady = useCallback((next: View, show: () => void) => {
    wanted.current = next;
    if (viewReady(next)) return show();
    void preloadView(next).then(() => {
      if (wanted.current === next) show();
    });
  }, []);
  // Another page steps in in place of the old one, in the main column only,
  // so the sidebar stays live; staying on the same page changes nothing. Once
  // a page has turned, pages arrive whole: their own entrance is for the first
  // load only, or it plays on after the turn.
  const mainRef = useRef<HTMLElement>(null);
  const turnPage = useCallback(
    (next: View, update: () => void) => {
      if (next === view) return update();
      mainRef.current?.setAttribute("data-turned", "");
      withPageTurn(mainRef.current, update);
    },
    [view],
  );
  // The owner's message from the press of Send until Core has it.
  const [pending, setPending] = useState<CusoMessage | null>(null);
  // When the owner's last message went in, until Cuso is seen working or
  // answering: his working row shows from the send, not from the next read.
  const [awaitingReply, setAwaitingReply] = useState<string | null>(null);
  // Server actions run one at a time: a read must never queue behind another
  // read, or a send behind both. An explicit view refresh requested while a
  // poll or send is in flight is coalesced in `queuedView` and runs as soon as
  // the active request settles so tab switches are never silently dropped.
  const reading = useRef(false);
  const sendingNow = useRef(false);
  const queuedView = useRef<View | null>(null);
  const pollEpoch = useRef(0);
  const overviewRef = useRef(initialOverview);
  const viewRef = useLatestRef(view);
  const actionsRef = useLatestRef(actions);
  const commitOverview = useCallback((next: CmoOverview) => {
    overviewRef.current = next;
    setRenderedOverview(next);
  }, []);
  const setOverview = useCallback(
    (next: CmoOverview) => {
      pollEpoch.current += 1;
      commitOverview(next);
    },
    [commitOverview],
  );

  async function saveEmailChoice(
    field: "enabled" | "recoveryEmails",
    enabled: boolean,
  ) {
    const error =
      field === "enabled"
        ? await actions.setEmailAsks(enabled)
        : await actions.setRecoveryEmails(enabled);
    if (!error) {
      const current = overviewRef.current;
      setOverview({
        ...current,
        emailAsks: { ...current.emailAsks, [field]: enabled },
      });
    }
    return error;
  }

  // The overview whose revisions the last poll named. Revisions apply only
  // while that overview is still on screen, so an overview an action handed
  // back since is never swapped for an older one.
  const named = useRef(
    initialMonthRevision ||
      initialOverview.calendarRevision ||
      initialOverview.updatesRevision
      ? {
          overview: initialOverview,
          calendarRevision:
            initialMonthRevision ?? initialOverview.calendarRevision,
          updatesRevision: initialOverview.updatesRevision,
        }
      : null,
  );

  const runRefresh = useCallback(
    async function runRefresh(targetView?: View, polling = false) {
      if (targetView !== undefined && !polling) queuedView.current = targetView;
      if (reading.current || sendingNow.current) return;
      const explicitView = queuedView.current;
      const activeView = explicitView ?? (polling ? targetView : undefined);
      if (activeView === undefined) return;
      queuedView.current = null;
      reading.current = true;
      const startedOverview = overviewRef.current;
      const startedEpoch = pollEpoch.current;
      try {
        const held =
          named.current?.overview === startedOverview ? named.current : null;
        const brandBrainUpdatedAt = startedOverview.brandBrainUpdatedAt
          ? new Date(startedOverview.brandBrainUpdatedAt).toISOString()
          : null;
        const state = await actionsRef.current
          .loadApp({
            // The open chat needs its thread on any page; "chat" reads every
            // slice a page reads, and the thread's too.
            view: chatOpenRef.current ? "chat" : activeView,
            calendarRevision: held?.calendarRevision,
            updatesRevision: held?.updatesRevision,
            brandBrainUpdatedAt,
          })
          .catch(() => null);
        // A send or a committed mutation can overtake a read. Retry explicit
        // reads after that write, keeping any more recent navigation request.
        if (pollEpoch.current !== startedEpoch) {
          queuedView.current ??= explicitView;
          return;
        }
        if (activeView === "chat" && !polling) {
          setChatSearch(state?.overview && state.messages ? "ready" : "failed");
        }
        if (!state?.overview) return;
        const next = withHeldMonth(state.overview, startedOverview);
        const calendarRevision =
          state.overview.monthRevision ?? state.overview.calendarRevision;
        const updatesRevision = state.overview.updatesRevision;
        named.current =
          calendarRevision || updatesRevision
            ? { overview: next, calendarRevision, updatesRevision }
            : null;
        commitOverview(next);
        if (state.messages !== undefined) setMessages(state.messages);
        if (state.work !== undefined) setWork(state.work);
        setAwaitingReply((since) =>
          since &&
          (next.botStatus === "RUNNING" ||
            Date.now() - Date.parse(since) > REPLY_WAIT_MS ||
            (state.messages ?? []).some(
              (message) => message.fromCuso && message.createdAt > since,
            ))
            ? null
            : since,
        );
        // Search and Brand Brain also fetch messages. Only a visible chat
        // that actually received its timeline should clear the room.
        if (
          next.chatUnreadCount &&
          next.chatRoomRevision &&
          state.messages?.length &&
          chatOpenRef.current &&
          !searchOpenRef.current &&
          document.visibilityState === "visible"
        ) {
          rememberRead(next);
          const read = await actionsRef.current
            .markChatRead?.(next.chatRoomRevision)
            .catch(() => false);
          if (read && overviewRef.current === next) {
            const seen = { ...next, chatUnreadCount: 0, chatUnreadAt: [] };
            if (named.current?.overview === next) named.current.overview = seen;
            commitOverview(seen);
          }
        }
      } finally {
        reading.current = false;
        await runRefresh();
      }
    },
    [actionsRef, commitOverview, rememberRead, searchOpenRef],
  );
  const refresh = useCallback(
    (targetView?: View) => runRefresh(targetView ?? viewRef.current),
    [runRefresh, viewRef],
  );

  // A post picked on Today or Pictures opens on the Calendar, once: any
  // other way onto the Calendar opens it with nothing selected.
  const showChat = useCallback(
    (open: boolean, asPage = false) => {
      if (open) setChatPage(asPage);
      chatOpenRef.current = open;
      setChatOpen(open);
      if (!open) setTopicId(null);
      if (open) void runRefresh(viewRef.current);
    },
    [runRefresh, viewRef],
  );
  const leaveChatPage = useCallback(() => {
    // The full-page chat gives way to the page. Only a deliberately opened
    // desktop panel stays open, floating or docked as the owner left it.
    // A page picked from the phone's full-screen chat shows the page.
    if (chatFull || window.matchMedia("(max-width: 860px)").matches)
      showChat(false);
  }, [chatFull, showChat]);
  const go = useCallback(
    (next: View, entryId: string | null = null, setting?: Section) => {
      const hash = setting && setting !== "billing" ? "#" + setting : "";
      setChatTarget(next === "chat" && entryId ? { id: entryId } : null);
      if (next === "chat") {
        wanted.current = next;
        showChat(true, true);
        const target = pagePath("chat", overview.projectId, pathBase);
        if (window.location.pathname !== target) {
          window.history.pushState(null, "", target);
        }
        return;
      }
      whenReady(next, () => {
        const switched = next !== view;
        turnPage(next, () => {
          leaveChatPage();
          setSettingsHash(hash);
          if (entryId) setFocusRequest((n) => n + 1);
          setFocusEntry(entryId);
          selectView(next);
        });
        const target = pagePath(next, overview.projectId, pathBase) + hash;
        if (
          `${window.location.pathname}${window.location.search}${window.location.hash}` !==
          target
        ) {
          window.history.pushState(null, "", target);
        }
        if (switched && (next === "brain" || next === "results")) {
          void refresh(next);
        }
      });
    },
    [
      leaveChatPage,
      overview.projectId,
      pathBase,
      refresh,
      selectView,
      showChat,
      turnPage,
      view,
      whenReady,
    ],
  );
  useEventListener("window", "popstate", () => {
    setChatTarget(null);
    const next = viewAtPath(window.location.pathname, pathBase) ?? "today";
    if (next === "chat") {
      wanted.current = next;
      showChat(true, true);
      return;
    }
    setSettingsHash(window.location.hash);
    const switched = next !== view;
    whenReady(next, () => {
      turnPage(next, () => {
        leaveChatPage();
        setFocusEntry(null);
        selectView(next);
      });
      if (switched && (next === "brain" || next === "results")) {
        void refresh(next);
      }
    });
  });
  const openOnCalendar = useCallback(
    (entryId: string) => go("calendar", entryId),
    [go],
  );
  const [draft, setDraft] = useState("");
  const [sending, startSending] = useTransition();
  const [sendFailed, setSendFailed] = useState(false);
  const [unsent, setUnsent] = useState<string[]>([]);
  const [suggested, setSuggested] = useState<string | null>(null);
  const composerPictures = useComposerPictures(
    overview.chatPictures === true ? actions.uploadChatPicture : undefined,
  );
  const picked = composerPictures.picked;
  const takesPictures =
    overview.chatPictures === true && actions.uploadChatPicture !== undefined;
  // A screenshot dropped anywhere on the chat goes into the box, never
  // replacing the app in the tab.
  const dropPictures = {
    onDragOver: (event: React.DragEvent) => {
      if (event.dataTransfer.types.includes("Files")) event.preventDefault();
    },
    onDrop: (event: React.DragEvent) => {
      if (event.dataTransfer.files.length === 0) return;
      event.preventDefault();
      composerPictures.add(event.dataTransfer.files);
      input.current?.focus();
    },
  };
  const input = useRef<HTMLTextAreaElement>(null);
  const suggestRow = useRef<HTMLDivElement>(null);
  // A weekly report opened from Results: the chips ask about that report,
  // while the chat stays open over Results.
  const topic =
    chatOpen && view === "results"
      ? overview.updates.find((update) => update.id === topicId)
      : undefined;
  const topicLead = topic
    ? `About the weekly report of ${new Date(topic.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ("${topic.headline}"): `
    : "";
  // Shortest first, so the short ones share a row and the set keeps to two
  // lines in the panel.
  const chips = (
    topic
      ? [
          "What drove these results?",
          "What should we change next week?",
          "Which post did best?",
        ]
      : suggestions(overview)
  ).sort((a, b) => a.length - b.length);
  useSuggestRoom(suggestRow, chips.join("\n"));
  const end = useRef<HTMLDivElement>(null);

  // A connection redirect lands on /?step=connect; show the page's own address
  // while keeping ?project= pinned for multi-tab isolation.
  useCmoAppInitialUrl(
    initialView,
    overview.projectId,
    pathBase,
    setSettingsHash,
  );

  function openSearch() {
    if (searchOpen) return;
    setSearchOpen(true);
    setChatSearch("loading");
    void runRefresh("chat");
  }
  useEventListener("document", "keydown", (event) => {
    if (
      (event.metaKey || event.ctrlKey) &&
      event.key.toLowerCase() === "k" &&
      !event.isComposing
    ) {
      event.preventDefault();
      if (searchOpen) setSearchOpen(false);
      else openSearch();
    }
  });

  /** Poll only while the document is visible and refresh when visibility returns. */
  function poll() {
    if (document.visibilityState === "visible") void runRefresh(view, true);
  }
  useInterval(poll, POLL_MS, {
    resetKey: overview,
    onStart: () => {
      if (
        overview === initialOverview &&
        chatOpen &&
        overview.chatUnreadCount
      ) {
        if (
          initialMessages.length &&
          !searchOpen &&
          document.visibilityState === "visible"
        )
          rememberRead(overview);
        poll();
      }
    },
  });
  useEventListener("document", "visibilitychange", poll);

  const thread = buildThread(
    overview,
    pending ? [...messages, pending] : messages,
    work,
  );
  const threadLength = thread.length;
  // Keep the thread's working row visible while a chat-started picture, video
  // or voice-over is still generating between Turn 1 and Turn 2 (avoiding
  // non-chat background jobs and skipping when the making card is already the
  // last rendered item so we never stack two identical animated rows).
  const hiredAtIso = overview.hiredAt
    ? new Date(overview.hiredAt).toISOString()
    : null;
  const activeMediaWork = work.find(
    (made) =>
      made.state === "making" &&
      isMedia(made) &&
      Boolean(made.sourceTurnId) &&
      (!hiredAtIso || new Date(made.at).toISOString() > hiredAtIso),
  );
  const botBusy = overview.botStatus === "RUNNING" || awaitingReply !== null;
  const lastItem = thread.at(-1);
  const makingCardAtBottom =
    lastItem?.kind === "work" && lastItem.work.state === "making";
  const activeWorkStep =
    !botBusy && activeMediaWork && isMedia(activeMediaWork)
      ? `Making your ${CHAT_WORK_NOUN[activeMediaWork.kind]}`
      : null;
  const showWorkingRow =
    botBusy || (activeMediaWork !== undefined && !makingCardAtBottom);
  // Closed chat stops polling `work`, so the closed-bubble dot tracks live bot
  // status/reply state rather than potentially stale `work`.
  const dockWorking = botBusy || (chatOpen && activeMediaWork !== undefined);
  const working = showWorkingRow
    ? (overview.activity?.step ?? activeWorkStep ?? "")
    : null;
  useScrollIntoViewWhen(
    () => document.getElementById("chat-item-" + chatTarget?.id),
    chatFull && !!chatTarget,
    { block: "center", resetKey: chatTarget },
  );
  useScrollIntoViewWhen(end, chatOpen && threadLength > 0 && !chatTarget, {
    block: "end",
    resetKey: `${threadLength}:${working === null ? "idle" : `busy:${working}`}`,
  });

  const compose = useCallback(
    (text: string) => {
      // Over the page it was asked from, not the chat's own page.
      showChat(true, chatFull);
      if (text && draft.trim() && text !== draft) setSuggested(text);
      else if (text) setDraft(text);
      window.setTimeout(() => input.current?.focus(), 0);
    },
    [chatFull, showChat, draft],
  );

  // Core writes Polar's answer before the change returns, so the card reads
  // it now; an upgrade's credits follow with Polar's paid order on the poll.
  const changePlan: ChangePlan = async (tier) => {
    const result = await actions.changePlan(tier);
    if (result.change) await refresh();
    return result;
  };

  const topUp = topUpOffer(overview, actions.startTopUp);
  // A tester continues without a subscription; the overview then shows him
  // working on his Tester credits.
  const skip = skipOffer(overview, async () => {
    const { error } = await actions.skipSubscription();
    if (!error) await refresh();
    return error;
  });
  // A refused change (the draft moved on meanwhile) shows the draft as it is now.
  const settleDraft = async (change: Promise<DraftResult>) => {
    const { overview: next, error } = await change;
    if (next) setOverview(next);
    else await refresh();
    return error;
  };
  const retryCommercial = actions.retryCommercial;
  const onRetryCommercial = retryCommercial
    ? async (commercial: CmoCommercial) => {
        const { replacementId, error } = await retryCommercial(commercial.id);
        if (error) return error;
        const current = overviewRef.current;
        const commercials = current.commercials ?? [];
        if (
          replacementId &&
          !commercials.some(({ id }) => id === replacementId)
        ) {
          setOverview({
            ...current,
            commercials: [
              ...commercials.filter(({ id }) => id !== commercial.id),
              {
                ...commercial,
                id: replacementId,
                status: "QUEUED",
                canRetry: false,
                error: null,
              },
            ],
          });
        }
        // The retry is already accepted. A failed refresh can wait for the next poll.
        void refresh("calendar");
        return null;
      }
    : undefined;
  const retryComment = actions.retryFirstComment;
  const onRetryComment = retryComment
    ? (id: string, revision: number) => settleDraft(retryComment(id, revision))
    : undefined;
  const draftActions: DraftActions = {
    approve: (postId, revision, tikTokSettings) =>
      settleDraft(actions.approveDraft(postId, revision, tikTokSettings)),
    tikTokCreator: actions.readTikTokCreator,
    decline: (postId, revision) =>
      settleDraft(actions.declineDraft(postId, revision)),
    edit: (postId, revision, text) =>
      settleDraft(actions.editDraft(postId, revision, text)),
  };
  const cardActions: CardActions = {
    approve: async () => setOverview(await actions.approveStrategy()),
    revert: async (id) => setOverview(await actions.revertUpdate(id)),
    retryLearning: async () => {
      const result = await actions.retryLearning();
      setOverview(result.overview);
      return result.error;
    },
    compose,
    open: (target) => go(target),
    topUp,
    drafts: draftActions,
  };

  function send(event: React.FormEvent) {
    event.preventDefault();
    const content = draft.trim();
    // Enter waits for the last message like the disabled Send button does.
    if ((!content && picked.length === 0) || sendingNow.current) return;
    if (composerPictures.tooMany) return;
    const pictures = composerPictures.take();
    setChatTarget(null);
    setDraft("");
    setSuggested(null);
    setTopicId(null);
    setSendFailed(false);
    const sentAt = new Date().toISOString();
    setPending({
      id: `sending-${sentAt}`,
      fromCuso: false,
      author: name || email,
      content,
      ...(pictures.length > 0
        ? {
            pictures: pictures.map(({ name, preview }) => ({
              name,
              url: preview,
            })),
          }
        : {}),
      createdAt: sentAt,
      sending: true,
    });
    sendingNow.current = true;
    pollEpoch.current += 1;
    startSending(async () => {
      // A message that did not send comes back to the box, not lost.
      try {
        const uploaded =
          pictures.length > 0 ? await composerPictures.uploadAll(pictures) : [];
        const stored = await actions.sendMessage(
          [content, ...uploaded.map(pictureMarkdown)]
            .filter(Boolean)
            .join("\n\n"),
          // On /chat the page beneath is not what the owner is looking at.
          pageContext(chatFull ? "chat" : view),
        );
        if (stored) {
          setMessages((current) =>
            current.some((message) => message.id === stored.id)
              ? current
              : [...current, stored],
          );
        }
        setAwaitingReply(stored?.createdAt ?? sentAt);
        for (const { preview } of pictures) URL.revokeObjectURL(preview);
      } catch (error) {
        composerPictures.putBack(pictures, error);
        if (input.current?.value) {
          if (content) setUnsent((previous) => [...previous, content]);
          else setSendFailed(true);
        } else {
          setDraft((current) => current || content);
          setSendFailed(true);
        }
      } finally {
        sendingNow.current = false;
        setPending(null);
        void runRefresh();
      }
    });
  }

  function openUpdate(id: string) {
    setTopicId(id);
    showChat(true);
    window.setTimeout(
      () =>
        document
          .getElementById(`update-${id}`)
          ?.scrollIntoView({ block: "center" }),
      0,
    );
  }

  // Closed at once; the next overview read no longer carries it.
  const [closedUpgrade, setClosedUpgrade] = useState<string | null>(null);
  const upgrade =
    overview.upgrade && overview.upgrade.versionId !== closedUpgrade
      ? overview.upgrade
      : null;
  const closeUpgrade = (versionId: string) => {
    setClosedUpgrade(versionId);
    void actions.markUpgradeSeen(versionId).catch(() => undefined);
  };

  const [shareOpen, setShareOpen] = useState(false);
  const [connectAgentOpen, setConnectAgentOpen] = useState(false);
  const [referral, setReferral] = useState<ReferralInfo | null>(null);
  const [referralLoading, setReferralLoading] = useState(false);
  const [referralError, setReferralError] = useState<string | null>(null);

  const fetchReferral = useCallback(async () => {
    if (!actions.loadReferral) return;
    setReferralLoading(true);
    setReferralError(null);
    try {
      const result = await actions.loadReferral();
      setReferral(result.referral);
      setReferralError(result.error);
    } catch {
      setReferralError("Could not load your share link right now. Try again.");
    } finally {
      setReferralLoading(false);
    }
  }, [actions]);

  const openShare = actions.loadReferral
    ? () => {
        setShareOpen(true);
        if (!referral && !referralLoading) {
          void fetchReferral();
        }
      }
    : undefined;

  const lead = pageLead(view, overview);
  const outOfCredits =
    strategyApproved(overview) && overview.billing.availableCredits <= 0;
  const pause = strategyApproved(overview) ? cmoPause(overview) : null;
  const month = monthStatus(overview);

  return (
    <CmoProjectIdContext.Provider value={overview.projectId}>
      <CmoPathBaseContext.Provider value={pathBase ?? null}>
        <div
          className="app"
          onClickCapture={(event) => bounceControl(event.target)}
          data-chat-docked={
            chatOpen && chatDocked && !chatFull ? "" : undefined
          }
        >
          <GlobalSearch
            open={searchOpen}
            overview={overview}
            thread={thread}
            chatSearch={chatSearch}
            webOrigin={webOriginOf(overview)}
            newsletter={actions.newsletter}
            onClose={() => setSearchOpen(false)}
            onPick={(hit) => {
              setSearchOpen(false);
              go(hit.view, hit.target ?? null, hit.section);
            }}
          />
          <Sidebar
            unread={unread}
            onSearch={openSearch}
            overview={overview}
            manyCusos={manyCusos}
            view={chatFull ? "chat" : view}
            onSelect={go}
            name={name}
            email={email}
            image={image}
            signOut={actions.signOut}
            onShare={openShare}
            onConnectAgent={() => setConnectAgentOpen(true)}
            topUp={topUp}
          />

          <main ref={mainRef} className="main">
            {/* A phone has no sidebar: the brand's menu sits in a top bar. */}
            <header className="phonebar">
              <BrandIdentity overview={overview} onSearch={openSearch} />
              {openShare ? (
                <button
                  type="button"
                  className="button button-small phonebar-share"
                  aria-label="Share"
                  onClick={openShare}
                >
                  <Gift size={14} aria-hidden="true" />
                  <span>Share</span>
                </button>
              ) : null}
              <PhoneAccount
                view={view}
                onSelect={go}
                manyCusos={manyCusos}
                onConnectAgent={() => setConnectAgentOpen(true)}
                signOut={actions.signOut}
              />
            </header>
            {month &&
            month.stage !== "paused" &&
            view !== "channels" &&
            view !== "settings" ? (
              <MonthProgressStrip status={month} view={view} onOpen={go} />
            ) : null}
            {pause ? (
              <PausedBanner
                pause={pause}
                billing={overview.billing}
                subscribe={actions.subscribe}
                openPortal={actions.openPortal}
                skip={skip}
              />
            ) : outOfCredits ? (
              <OutOfCreditsBanner topUp={topUp} />
            ) : null}

            {/* A new element per page, so each page opens at its top. */}
            <div
              className="scroll"
              key={view === "settings" ? "settings-" + section : view}
            >
              <div className={`page page-${view}`}>
                {/* A page whose chunk is still on its way holds the page's place; one that failed offers a retry. */}
                <ChunkBoundary
                  chunks={VIEW_CHUNKS[view]}
                  loading={<div className="page-loading" aria-busy="true" />}
                >
                  {lead &&
                  view !== "seo" &&
                  view !== "competitors" &&
                  view !== "trends" &&
                  view !== "settings" &&
                  view !== "channels" &&
                  view !== "pictures" ? (
                    <PageLead
                      {...lead}
                      line={
                        view === "results" ? (
                          <ResultsLead overview={overview} />
                        ) : (
                          lead.line
                        )
                      }
                    >
                      {view === "strategy" ? (
                        <StrategyLeadAside
                          overview={overview}
                          approve={async () =>
                            setOverview(await actions.approveStrategy())
                          }
                        />
                      ) : null}
                    </PageLead>
                  ) : null}
                  {view === "today" ? (
                    <>
                      <WeeklySearch
                        overview={overview}
                        actions={actions}
                        pendingOnly
                      />
                      <TodayPage
                        approve={draftActions.approve}
                        onRetryComment={onRetryComment}
                        overview={overview}
                        firstName={name.trim().split(/\s+/)[0] ?? ""}
                        open={(next, setting) => go(next, null, setting)}
                        openEntry={openOnCalendar}
                        onAsk={async (text) => {
                          await actions.sendMessage(text);
                          await refresh();
                        }}
                        loadText={actions.loadPieceText}
                        loadComments={actions.loadComments}
                        onConnectChannel={async (channel) => {
                          const key = channel.toLowerCase();
                          if (isSocialProvider(key)) {
                            const result = await actions.connectChannel(key);
                            if (result.url) {
                              window.location.assign(result.url);
                              return null;
                            }
                            if (result.error) return result.error;
                          }
                          go("channels");
                          return null;
                        }}
                        onSetChannelMode={
                          actions.setChannelMode
                            ? async (channel, mode) => {
                                const result = await actions.setChannelMode?.(
                                  channel,
                                  mode,
                                );
                                if (result?.overview)
                                  setOverview(result.overview);
                                return result?.error ?? null;
                              }
                            : undefined
                        }
                        initialPostId={initialPostId}
                        onResumeByHand={
                          actions.setPostingMode
                            ? async () => {
                                const result =
                                  await actions.setPostingMode?.("self");
                                if (result?.overview)
                                  setOverview(result.overview);
                                return result?.error ?? null;
                              }
                            : undefined
                        }
                        onMarkPosted={
                          actions.markPosted
                            ? async (postId, posted, url) => {
                                const result = await actions.markPosted?.(
                                  postId,
                                  posted,
                                  url,
                                );
                                if (result?.overview)
                                  setOverview(result.overview);
                                return result?.error ?? null;
                              }
                            : undefined
                        }
                      />
                    </>
                  ) : view === "calendar" ? (
                    <CalendarPage
                      key={focusRequest}
                      onRetryComment={onRetryComment}
                      overview={overview}
                      initialOpenId={focusEntry}
                      drafts={draftActions}
                      onConnect={() => go("channels")}
                      onConnectChannel={async (channel) => {
                        const key = channel.toLowerCase();
                        if (isSocialProvider(key)) {
                          const result = await actions.connectChannel(key);
                          if (result.url) {
                            window.location.assign(result.url);
                            return null;
                          }
                          if (result.error) return result.error;
                        }
                        go("channels");
                        return null;
                      }}
                      onSetChannelMode={
                        actions.setChannelMode
                          ? async (channel, mode) => {
                              const result = await actions.setChannelMode?.(
                                channel,
                                mode,
                              );
                              if (result?.overview)
                                setOverview(result.overview);
                              return result?.error ?? null;
                            }
                          : undefined
                      }
                      loadText={actions.loadPieceText}
                      onEditPieceText={
                        actions.updatePieceText
                          ? async (entryId, text) => {
                              const result = await actions.updatePieceText?.(
                                entryId,
                                text,
                              );
                              if (result?.overview)
                                setOverview(result.overview);
                              return result?.error ?? null;
                            }
                          : undefined
                      }
                      onRegenerateVisual={
                        actions.regenerateVisual
                          ? async (entryId, feedback) => {
                              const result = await actions.regenerateVisual?.(
                                entryId,
                                feedback,
                              );
                              if (result?.overview)
                                setOverview(result.overview);
                              return result?.error ?? null;
                            }
                          : undefined
                      }
                      onGenerateEntry={
                        actions.generateEntry
                          ? async (entryId) => {
                              const result =
                                await actions.generateEntry?.(entryId);
                              if (result?.overview)
                                setOverview(result.overview);
                              return result?.error ?? null;
                            }
                          : undefined
                      }
                      loadCommercial={actions.loadCommercial}
                      onRetryCommercial={onRetryCommercial}
                      onScheduleCommercial={
                        actions.scheduleCommercial
                          ? async (jobId, input) => {
                              const result = await actions.scheduleCommercial?.(
                                jobId,
                                input,
                              );
                              if (result?.overview)
                                setOverview(result.overview);
                              return result?.error ?? null;
                            }
                          : undefined
                      }
                      pieceExtra={(entry) => (
                        <>
                          <SearchAdControl
                            entry={entry}
                            overview={overview}
                            actions={actions}
                            onChange={setOverview}
                          />
                          <MetaAdControl
                            entry={entry}
                            overview={overview}
                            actions={actions}
                            onChange={setOverview}
                          />
                          {entry.status === "published" ||
                          entry.adCampaign ? null : (
                            <PauseButton
                              key={entry.id}
                              pause={async () =>
                                setOverview(await actions.pauseEntry(entry.id))
                              }
                            />
                          )}
                        </>
                      )}
                      onAsk={async (text) => {
                        await actions.sendMessage(text, pageContext(view));
                        await refresh();
                      }}
                      onOpenChat={() => go("chat")}
                    />
                  ) : view === "strategy" ? (
                    <StrategyPage
                      overview={overview}
                      onOpenCalendar={() => go("calendar")}
                      onAskCouncil={
                        overview.strategy
                          ? () => compose(MARKETING_COUNCIL_STRATEGY_PROMPT)
                          : undefined
                      }
                      onSetAds={async (monthly) => {
                        const result = await actions.setAdBudget(monthly);
                        if (result.overview) setOverview(result.overview);
                        return result.error;
                      }}
                      onApprove={async (versionId) =>
                        setOverview(await actions.approveStrategy(versionId))
                      }
                      onWriteNew={async () => {
                        const result = await actions.requestStrategy();
                        if (result.overview) setOverview(result.overview);
                        return result.error;
                      }}
                      onShare={actions.shareStrategy}
                    />
                  ) : view === "seo" ? (
                    <SeoPage
                      reviewId={overview.seoReview?.id}
                      onReviewed={(id) => {
                        const current = overviewRef.current;
                        if (current.seoReview?.id === id)
                          setOverview({ ...current, seoReview: undefined });
                      }}
                      timeZone={overview.timeZone}
                      actions={actions}
                      compose={compose}
                      measurement={overview.measurement}
                      measureError={nav.measureError}
                    />
                  ) : view === "results" ? (
                    <ResultsPage
                      overview={overview}
                      compose={compose}
                      openUpdate={openUpdate}
                      loadResults={actions.loadResults}
                      connectMeasurement={(provider) =>
                        actions.connectMeasurement(provider, "app")
                      }
                      measureError={nav.measureError}
                      ads={actions}
                      onChange={setOverview}
                      openView={go}
                    />
                  ) : view === "ads" || view === "budget" ? (
                    // "budget" was its own page: old links land on Ads.
                    <AdsPage
                      overview={overview}
                      actions={actions}
                      setAdBudget={actions.setAdBudget}
                      onChange={setOverview}
                      openView={go}
                      openEntry={openOnCalendar}
                    />
                  ) : view === "pictures" ? (
                    <PicturesPage
                      overview={overview}
                      actions={actions.pictures}
                      openPost={openOnCalendar}
                    />
                  ) : view === "competitors" ? (
                    <CompetitorsPage
                      overview={overview}
                      actions={actions.competitors}
                      compose={compose}
                    />
                  ) : view === "trends" ? (
                    <TrendsPage
                      overview={overview}
                      actions={actions.trends}
                      compose={compose}
                    />
                  ) : view === "newsletter" && actions.newsletter ? (
                    <NewsletterPage
                      focusIssue={focusEntry}
                      focusRequest={focusRequest}
                      actions={actions.newsletter}
                      onListSizeChange={() => void refresh()}
                    />
                  ) : view === "brain" ? (
                    <BrandBrainPage
                      overview={overview}
                      messages={messages}
                      onSave={async (brandBrain) =>
                        setOverview(await actions.saveBrandBrain(brandBrain))
                      }
                      onAsk={async (text) => {
                        await actions.sendMessage(text, pageContext(view));
                        await refresh();
                      }}
                      competitors={actions.competitors}
                    />
                  ) : (
                    <SettingsLayout
                      section={section}
                      emailEnabled={overview.emailAsks.available}
                      onSelect={(id) =>
                        id === "channels"
                          ? go("channels")
                          : go("settings", null, id)
                      }
                    >
                      {view === "channels" ? (
                        <ChannelsPage
                          managedGoogleAds={actions.managedGoogleAds}
                          overview={overview}
                          compose={compose}
                          connect={actions.connectChannel}
                          connectAds={actions.connectAds}
                          onChange={setOverview}
                          connectError={nav.connectError}
                          connectNotice={nav.connectNotice}
                          adsError={nav.adsError}
                          change={actions.changeChannel}
                          disconnect={actions.disconnectChannel}
                          setChannelMode={actions.setChannelMode}
                          setPostingMode={actions.setPostingMode}
                          openSeo={() => go("seo")}
                          openNewsletter={() => go("newsletter")}
                          connectMeasurement={(provider) =>
                            actions.connectMeasurement(provider, "channels")
                          }
                          measureError={nav.measureError}
                        />
                      ) : (
                        <SettingsPage
                          section={section}
                          overview={overview}
                          name={name}
                          email={email}
                          startOver={actions.startOver}
                          adminRestart={actions.adminRestart}
                          mayHire={mayHire}
                          setTimeZone={actions.setTimeZone}
                          setEmailAsks={(enabled) =>
                            saveEmailChoice("enabled", enabled)
                          }
                          setRecoveryEmails={(enabled) =>
                            saveEmailChoice("recoveryEmails", enabled)
                          }
                          signOut={actions.signOut}
                          topUp={topUp}
                          plans={plans}
                          loadPlans={actions.loadPlans}
                          changePlan={changePlan}
                          openPortal={actions.openPortal}
                          subscribe={actions.subscribe}
                          videoSettings={{
                            setPresenter: actions.setPresenter,
                            clearPresenter: actions.clearPresenter,
                            updateVideoSettings: actions.updateVideoSettings,
                          }}
                          onChange={setOverview}
                        />
                      )}
                    </SettingsLayout>
                  )}
                </ChunkBoundary>
              </div>
            </div>
          </main>
          <ChatDock
            unread={unread}
            open={chatOpen}
            onOpenChange={(open) => {
              setChatTarget(null);
              showChat(open);
              if (open) window.setTimeout(() => input.current?.focus(), 0);
              // Shut from its full page: the address goes back to the page.
              if (!open && chatFull) {
                window.history.replaceState(
                  null,
                  "",
                  pagePath(view, overview.projectId, pathBase) +
                    (view === "settings" ? settingsHash : ""),
                );
              }
            }}
            full={chatPage}
            docked={chatDocked}
            onDockedChange={setChatDocked}
            working={dockWorking}
          >
            <div className="scroll chat" {...dropPictures}>
              <div className="thread">
                {thread.map((item) => (
                  <div
                    className="thread-anchor"
                    id={"chat-item-" + threadKey(item)}
                    key={threadKey(item)}
                  >
                    <ThreadEntry
                      item={item}
                      overview={overview}
                      actions={cardActions}
                      name={name || email}
                      openCalendar={(id) => go("calendar", id)}
                      openSeo={() => go("seo")}
                      openSettings={() => go("settings")}
                      loadText={actions.loadChatWorkText}
                      loadTable={actions.loadChatWorkTable}
                    />
                  </div>
                ))}
                {showWorkingRow ? (
                  <CusoSays>
                    <Working
                      activity={overview.activity}
                      fallbackStep={activeWorkStep}
                    />
                  </CusoSays>
                ) : null}
              </div>
              {/* Outside the thread, so it adds no gap under the last message. */}
              <div ref={end} />
            </div>
            <div
              className="composer-wrap"
              data-typing={draft ? "" : undefined}
              {...dropPictures}
            >
              {/* Typing folds the suggestions away, so the words get their
                  room; inert keeps the folded chips out of reach. */}
              <div className="suggest" ref={suggestRow} inert={draft !== ""}>
                {chips.map((text) => (
                  <button
                    key={text}
                    type="button"
                    className="chip"
                    onClick={() => compose(topicLead + text)}
                  >
                    {text}
                  </button>
                ))}
              </div>
              {suggested ? (
                <div className="cf" role="status">
                  <span>
                    {suggested === MARKETING_COUNCIL_STRATEGY_PROMPT
                      ? "Add the council request to your draft?"
                      : "Add this request to your draft?"}
                  </span>
                  <button
                    className="button button-small"
                    type="button"
                    onClick={() => {
                      setDraft((current) =>
                        [current, suggested].filter(Boolean).join("\n\n"),
                      );
                      setSuggested(null);
                      input.current?.focus();
                    }}
                  >
                    Add request
                  </button>
                  <button
                    className="button button-ghost button-small"
                    type="button"
                    onClick={() => setSuggested(null)}
                  >
                    Keep draft
                  </button>
                </div>
              ) : null}
              {unsent.length > 0 ? (
                <div className="cf" role="alert">
                  <span>Your earlier message didn’t send.</span>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() => {
                      setDraft((current) =>
                        [unsent[0], current].filter(Boolean).join("\n\n"),
                      );
                      setUnsent((previous) => previous.slice(1));
                      input.current?.focus();
                    }}
                  >
                    Insert unsent text
                  </button>
                </div>
              ) : null}
              {sendFailed && !composerPictures.error ? (
                <p className="note" role="alert">
                  Your message didn't send. Try again.
                </p>
              ) : null}
              {composerPictures.error ? (
                <p className="note" role="alert">
                  {composerPictures.error}
                </p>
              ) : null}
              {composerPictures.tooMany ? (
                <p className="note" role="alert">
                  {`You can send up to ${MAX_CHAT_PICTURES} pictures at once. Remove some to send.`}
                </p>
              ) : null}
              <form className="composer" onSubmit={send}>
                <PickedPictures
                  pictures={picked}
                  onRemove={(id) => {
                    composerPictures.remove(id);
                    input.current?.focus();
                  }}
                />
                {takesPictures ? (
                  <AddPicturesButton
                    onAdd={(files) => {
                      composerPictures.add(files);
                      input.current?.focus();
                    }}
                  />
                ) : null}
                <textarea
                  ref={input}
                  rows={1}
                  value={draft}
                  aria-label={`Message ${AGENT_NAME}`}
                  placeholder={`Ask ${AGENT_NAME} anything, or tell him what to change`}
                  onChange={(event) => setDraft(event.target.value)}
                  onPaste={(event) => {
                    // Cells copied from a spreadsheet carry a picture of
                    // themselves beside the text: the text is meant.
                    if (
                      event.clipboardData.files.length === 0 ||
                      event.clipboardData.getData("text/plain")
                    )
                      return;
                    event.preventDefault();
                    composerPictures.add(event.clipboardData.files);
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing &&
                      event.nativeEvent.keyCode !== 229
                    )
                      send(event);
                  }}
                />
                <div className="composer-bar">
                  <button
                    type="submit"
                    className="send"
                    aria-label="Send"
                    disabled={
                      sending ||
                      composerPictures.tooMany ||
                      (!draft.trim() && picked.length === 0)
                    }
                  >
                    <ArrowUp size={16} aria-hidden="true" />
                  </button>
                </div>
              </form>
            </div>
          </ChatDock>
          {shareOpen ? (
            <ShareDialog
              referral={referral}
              loading={referralLoading}
              error={referralError}
              onRetry={() => void fetchReferral()}
              onClose={() => setShareOpen(false)}
            />
          ) : null}
          {connectAgentOpen ? (
            <ConnectAgentDialog
              businessName={overview.businessName}
              onClose={() => setConnectAgentOpen(false)}
            />
          ) : null}
          {upgrade ? (
            <UpgradeNotice
              upgrade={upgrade}
              onClose={() => closeUpgrade(upgrade.versionId)}
            />
          ) : null}
          <TabBar
            view={chatFull ? "chat" : view}
            onSelect={go}
            needs={todayAttention(overview).count}
          />
        </div>
      </CmoPathBaseContext.Provider>
    </CmoProjectIdContext.Provider>
  );
}

/** Strategy's status beside its lead, and the approval while it is a draft. */
function StrategyLeadAside({
  overview,
  approve,
}: {
  overview: CmoOverview;
  approve: () => Promise<void>;
}) {
  if (!overview.strategy) return null;
  if (strategyApproved(overview)) return <StatusText>Approved</StatusText>;
  return overview.strategyShort || !overview.viewerCanApprove ? (
    <span className="muted">Draft</span>
  ) : (
    <ApproveDraft approve={approve} />
  );
}

/** Takes a piece out of the plan and cancels its post after inline confirmation. */
export function PauseButton({ pause }: { pause: () => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();
  if (confirming) {
    return (
      <span className="inline-confirm" role="group" aria-label="Confirm cancel">
        <span className="note">
          {failed
            ? "Could not cancel this post. Try again."
            : "Cancel this post? It won't go out."}
        </span>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              setFailed(false);
              try {
                await pause();
                setConfirming(false);
              } catch {
                setFailed(true);
              }
            })
          }
        >
          {pending ? "Cancelling…" : "Yes, cancel post"}
        </button>
        <button
          type="button"
          className="button button-ghost button-small"
          disabled={pending}
          onClick={() => {
            setFailed(false);
            setConfirming(false);
          }}
        >
          Keep
        </button>
      </span>
    );
  }
  return (
    <button
      type="button"
      className="button button-ghost button-small"
      disabled={pending}
      onClick={() => {
        setFailed(false);
        setConfirming(true);
      }}
    >
      Pause this post
    </button>
  );
}

function threadKey(item: ThreadItem): string {
  if (item.kind === "message") return `m-${item.message.id}`;
  if (item.kind === "update") return `u-${item.update.id}`;
  if (item.kind === "work") return `w-${item.work.id}`;
  return item.kind;
}

function ThreadEntry({
  item,
  overview,
  actions,
  name,
  openCalendar,
  openSeo,
  openSettings,
  loadText,
  loadTable,
}: {
  item: ThreadItem;
  overview: CmoOverview;
  actions: CardActions;
  name: string;
  openCalendar: (id?: string) => void;
  openSeo: () => void;
  openSettings: () => void;
  loadText: (id: string) => Promise<string | null>;
  loadTable: (id: string) => Promise<ChatTable | null>;
}) {
  let card: React.ReactNode = null;
  switch (item.kind) {
    case "message":
      return (
        <ChatMessage
          message={item.message}
          at={item.at}
          name={name}
          overview={overview}
          actions={actions}
        />
      );
    case "work":
      return (
        <CusoSays at={item.at}>
          <MadeInChat
            work={item.work}
            compose={actions.compose}
            loadText={loadText}
            loadTable={loadTable}
            openSeo={openSeo}
            openCalendar={openCalendar}
          />
        </CusoSays>
      );
    case "welcome":
      return (
        <CusoSays at={item.at}>
          <p className="txt">
            Your strategy is ready. Open Calendar to review your posts, or tell
            me here what you'd like to change.
          </p>
        </CusoSays>
      );
    case "learning":
      card = (
        <LearningCard
          brain={overview.brandBrain}
          state={overview.learning}
          actions={actions}
        />
      );
      break;
    case "brandBrain":
      card = overview.brandBrain ? (
        <BrandBrainCard brandBrain={overview.brandBrain} actions={actions} />
      ) : null;
      break;
    case "strategy":
      card = <StrategyCard overview={overview} actions={actions} />;
      break;
    case "connect":
      card = <ConnectCard actions={actions} />;
      break;
    case "production":
      card = (
        <ProductionCard
          canApprove={overview.viewerCanApprove}
          production={overview.production}
          connect={() => actions.open("channels")}
          month={monthMade(overview)}
          timeZone={overview.timeZone}
          billing={overview.billing}
          openCalendar={openCalendar}
          openSettings={openSettings}
        />
      );
      break;
    case "update":
      card = (
        <div id={`update-${item.update.id}`}>
          <UpdateCard
            update={item.update}
            actions={actions}
            approved={
              overview.strategyVersion?.approvedAt != null &&
              new Date(item.update.at) >=
                new Date(overview.strategyVersion?.approvedAt)
            }
            superseded={
              item.superseded === true ||
              (overview.strategyVersion?.approvedAt != null &&
                new Date(item.update.at) <
                  new Date(overview.strategyVersion?.approvedAt))
            }
          />
          {item.trace ? <HowIGotHere trace={item.trace} /> : null}
        </div>
      );
      break;
  }
  return card ? <CusoSays at={item.at}>{card}</CusoSays> : null;
}

/**
 * Approves the newest version from the Strategy page; Cuso makes the month
 * from it. A refused approval says so instead of leaving the page.
 */
function ApproveDraft({ approve }: { approve: () => Promise<void> }) {
  const [pending, startApproving] = useTransition();
  const [failed, setFailed] = useState(false);
  return (
    <button
      type="button"
      className="button button-small"
      disabled={pending}
      title={failed ? "That didn't go through. Try again." : undefined}
      onClick={() =>
        startApproving(async () => {
          setFailed(false);
          try {
            await approve();
          } catch {
            setFailed(true);
          }
        })
      }
    >
      {pending ? "Approving…" : failed ? "Try again" : "Approve"}
    </button>
  );
}

/**
 * Cuso making the month, as one card that fills up: his rounds report to
 * Core, and the owner sees how far the month is and where to read it.
 */
function ProductionCard({
  canApprove,
  production,
  connect,
  month,
  timeZone,
  billing,
  openCalendar,
  openSettings,
}: {
  canApprove: boolean;
  production: CmoOverview["production"];
  /** The month's posts and how many are made, as Today and the Calendar say. */
  month: { ready: number; total: number };
  timeZone: string;
  billing: CmoOverview["billing"];
  openCalendar: (id?: string) => void;
  connect: () => void;
  openSettings: () => void;
}) {
  const publishing = production.publishing;
  const noPicture = withoutPictureLine(production);
  const ready = production.state === "ready";
  // cmo-v22: Core plans every post of the paid month before any is made.
  const planning = production.state === "planning";
  const share = productionShare(production);
  // Between two runs the month is partly made: only a month with no words
  // yet is about to start.
  const notStarted =
    production.state === "starting" && production.written === 0;
  const hasProgress = month.ready > 0 || production.written > 0;
  const spend =
    ready || month.ready > 0 ? monthSpendSummary(billing.usage) : null;
  return (
    <div className="production">
      <p className="production-head">
        {production.state === "running" || planning ? (
          <span className="dot live" aria-hidden="true" />
        ) : null}
        <b>
          {ready
            ? publishing
              ? "Upcoming social posts"
              : "Your latest drafts"
            : planning
              ? `${AGENT_NAME} is planning your month`
              : production.state === "paused"
                ? "Your month is paused"
                : production.state === "stuck"
                  ? "Making your month stopped"
                  : production.state === "blocked"
                    ? hasProgress
                      ? `${AGENT_NAME} couldn't resume your month`
                      : `${AGENT_NAME} couldn't start your month`
                    : notStarted
                      ? `${AGENT_NAME} is about to make your month`
                      : `${AGENT_NAME} is making your month`}
        </b>
        {planning || publishing ? null : (
          <span className="note num">
            {month.ready} of {month.total} ready
          </span>
        )}
      </p>
      {publishing ? (
        <PublishingStatus
          canApprove={canApprove}
          status={publishing}
          connect={connect}
        />
      ) : null}
      {ready && publishing ? null : (
        <span
          className="uprogress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={share}
          aria-label="Month made"
        >
          <span style={{ width: `${share}%` }} />
        </span>
      )}
      {ready && publishing && !noPicture ? null : (
        <p className="note">
          {ready
            ? (noPicture ?? "Check Calendar for the status of each post.")
            : planning
              ? "He plans every post your plan makes, topic by topic, then makes them. This takes a few minutes."
              : production.state === "paused"
                ? `You asked ${AGENT_NAME} to pause. He makes no new posts until you tell him to go on. Scheduled posts still go out.`
                : production.state === "stuck"
                  ? stoppedNote(production, month.total, timeZone)
                  : production.state === "blocked"
                    ? hasProgress
                      ? "Something on our side keeps him from resuming. He tries again every ten minutes."
                      : "Something on our side keeps him from starting. He tries again every ten minutes."
                    : notStarted
                      ? "He starts shortly: first every post's words, then the pictures."
                      : production.state === "starting"
                        ? `${productionSteps(production, month.total)}. He makes the rest shortly.`
                        : `${productionSteps(production, month.total)}. First the words, then the pictures.`}
        </p>
      )}
      {spend ? (
        <p className="note num">
          {spend.headline}
          {spend.detail ? ` (${spend.detail})` : ""}.
        </p>
      ) : null}
      <div className="production-actions">
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={() => openCalendar()}
        >
          <CalendarDays size={14} aria-hidden="true" />
          See your calendar
        </button>
        {spend ? (
          <button
            type="button"
            className="button button-ghost button-small"
            onClick={openSettings}
          >
            See breakdown
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * A message in the chat. One that came in by email says so, and the rest of
 * its email thread is folded under it (ADR 0093 decision 3).
 */
function ChatMessage({
  message,
  at,
  name,
  overview,
  actions,
}: {
  message: CusoMessage;
  at: string;
  name: string;
  overview: CmoOverview;
  actions: CardActions;
}) {
  const thread = message.replies?.length ? (
    <EmailThread count={message.replies.length}>
      {message.replies.map((reply) => (
        <ChatMessage
          key={reply.id}
          message={reply}
          at={reply.createdAt}
          name={name}
          overview={overview}
          actions={actions}
        />
      ))}
    </EmailThread>
  ) : null;
  if (!message.fromCuso) {
    return (
      <div className="msg msg-mine">
        <div className="mbody">
          <MessageMeta
            author={message.author || name}
            at={at}
            byEmail={message.byEmail}
          />
          {message.content ? <p className="txt">{message.content}</p> : null}
          <MessagePictures pictures={message.pictures} />
          {message.sending ? (
            <p className="note msg-sending" role="status">
              Sending…
            </p>
          ) : null}
          {thread}
        </div>
      </div>
    );
  }
  if (message.week) {
    return (
      <CusoSays at={at}>
        <CompetitorWeekCard week={message.week} actions={actions} />
      </CusoSays>
    );
  }
  return (
    <CusoSays at={at}>
      <MessageText
        content={message.content}
        inline={(text) => renderInline(text, webOriginOf(overview))}
      />
      {message.trace ? <HowIGotHere trace={message.trace} /> : null}
      {thread}
    </CusoSays>
  );
}

/** An email thread's replies, closed until opened, like "How I got here". */
function EmailThread({
  count,
  children,
}: {
  count: number;
  children: React.ReactNode;
}) {
  return (
    <details className="trace email-thread">
      <summary>{count === 1 ? "1 reply" : `${count} replies`}</summary>
      <div className="email-thread-body">{children}</div>
    </details>
  );
}

interface CusoSaysProps {
  at?: string;
  children: React.ReactNode;
}

function CusoSays({ at, children }: CusoSaysProps) {
  return (
    <div className="msg msg-cuso">
      <div className="mbody">
        <MessageMeta author={AGENT_NAME} at={at} fromCuso />
        {children}
      </div>
    </div>
  );
}

function MessageMeta({
  author,
  at,
  byEmail = false,
  fromCuso = false,
}: {
  fromCuso?: boolean;
  author: string;
  at?: string;
  byEmail?: boolean | undefined;
}) {
  return (
    <span className="meta">
      {fromCuso ? <CusoFace size={26} /> : null}
      <b>{author}</b>
      {at ? <LocalStamp at={at} /> : null}
      {byEmail ? <span className="meta-via">by email</span> : null}
    </span>
  );
}
