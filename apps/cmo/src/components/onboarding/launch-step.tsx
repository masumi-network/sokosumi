"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { cmoMonthFloor } from "@sokosumi/utils";
import { ArrowRight, Calendar, Check, Loader2 } from "lucide-react";
import { useRef, useState, useTransition } from "react";
import { useScrollIntoViewWhen } from "../../hooks/effects/use-scroll-into-view-when";
import { useStoredString } from "../../hooks/use-stored-string";
import { AGENT_NAME } from "../../lib/agent";
import { firstWeekPosts } from "../../lib/by-hand";
import {
  channelLabel,
  isSocialProvider,
  type SocialProvider,
} from "../../lib/calendar";
import { channelInfo, channelKey } from "../../lib/channels";
import { joinNames } from "../../lib/names";
import {
  type LiveMonthGeneration,
  liveMonthGeneration,
  monthGivenUp,
  retryWhen,
  stoppedNote,
} from "../../lib/production";
import { calendarIsExamples, strategyApproved } from "../../lib/strategy";
import { dayIn } from "../../lib/today";
import type { AdActions } from "../ads";
import { cmoPause } from "../app/paused";
import { ChannelIcon } from "../channel-icon";
import {
  AutoPublishSwitch,
  type SetChannelMode,
  type SetPostingMode,
} from "../channel-review";
import { MonthProgressBox } from "../month-progress-status";
import { StatusDisc } from "../status";
import { money, SOURCE_ICONS } from "../strategy-core";
import { CusoScene } from "./cuso-scene";
import {
  optionalChannels,
  strategyChannels,
  strategySocialChannels,
} from "./launch-channels";

type Source = CmoOverview["measurement"][number];

/** Where Cuso reads the numbers, not connected yet. */
export function measurementToConnect(overview: CmoOverview): Source[] {
  return (overview.measurement ?? []).filter(
    (source) => !source.readOnly && source.status !== "connected",
  );
}

const isAds = (key: string): key is "google_ads" | "meta_ads" =>
  key === "google_ads" || key === "meta_ads";

interface LaunchStepProps {
  setChannelMode?: SetChannelMode;
  /** Saves who posts: Cuso, or the owner by hand. */
  setPostingMode?: SetPostingMode;
  onChange?: (overview: CmoOverview) => void;
  overview: CmoOverview;
  onConnect: (
    provider: SocialProvider | "tiktok",
  ) => Promise<{ url: string | null; error: string | null }>;
  onConnectAds: AdActions["connectAds"];
  /** Connects Google Analytics, Search Console or Shopify to Cuso. */
  onConnectMeasurement?: (
    provider: Source["provider"],
  ) => Promise<{ url: string | null; error: string | null }>;
  /** Records the finish and opens the app. */
  onGoToday: () => void | Promise<void>;
  /** Reports when the launch celebration screen opens or closes. */
  onCelebratingChange?: (celebrating: boolean) => void;
  /** Why a connection came back without an account, from the return address. */
  notice?: string | null;
}

function isNextRedirectError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "digest" in error &&
    typeof (error as { digest?: unknown }).digest === "string" &&
    (error as { digest: string }).digest.startsWith("NEXT_REDIRECT")
  );
}

interface LaunchCelebrationCopy {
  heading: string;
  intro: string;
  statusBox: { title: string; detail: string } | null;
  thisMonthValue: string;
}

/**
 * Unified copy and status for the post-Launch screen so the heading, intro,
 * inline status box, and "This month" summary row never disagree when billing
 * is paused or production stopped.
 */
function launchCelebrationCopy(
  overview: CmoOverview,
  planningMonth: boolean,
  floorTotal: number,
  liveProgress: LiveMonthGeneration | null,
): LaunchCelebrationCopy {
  const { production } = overview;
  const beyondSuffix =
    production.beyondPlan.length > 0
      ? `, ${production.beyondPlan.length} more with a bigger plan`
      : "";
  const floorLabel =
    floorTotal > 0
      ? `At least ${floorTotal.toLocaleString("en-US")} posts`
      : "";
  const formatMonth = (suffix: string, fallback: string) =>
    planningMonth
      ? floorLabel
        ? `${floorLabel} (${suffix})`
        : fallback
      : production.total > 0
        ? `${production.total} posts and ads${beyondSuffix}${suffix ? ` (${suffix})` : ""}`
        : "";

  const pause = cmoPause(overview);
  if (pause) {
    const fixPayment = pause === "fixPayment";
    return {
      heading: `${AGENT_NAME} is paused.`,
      intro: fixPayment
        ? `Your last payment failed, so ${AGENT_NAME} cannot plan or post until it goes through.`
        : `${AGENT_NAME} needs an active plan before he can plan or post your month.`,
      statusBox: {
        title: fixPayment ? "Payment failed" : "Plan paused",
        detail: fixPayment
          ? "Open Today or Settings to fix your payment. Work starts again once it goes through."
          : "Open Today to pick a plan and start your month.",
      },
      thisMonthValue: formatMonth("paused", "Paused until billing is active"),
    };
  }

  if (overview.billing.availableCredits <= 0) {
    return {
      heading: `${AGENT_NAME} is paused.`,
      intro: `${AGENT_NAME} is out of credits, so new planning and post generation wait until you top up. Already-scheduled posts can still go out.`,
      statusBox: {
        title: "Out of credits",
        detail:
          "Open Today or Settings to top up. New planning and post generation resume once credits are added.",
      },
      thisMonthValue: formatMonth("paused", "Paused until you top up"),
    };
  }

  if (production.state === "stuck") {
    const givenUp = monthGivenUp(production);
    const detail = givenUp
      ? stoppedNote(production, production.total, overview.timeZone)
      : planningMonth
        ? `Planning stopped before your month was written. ${AGENT_NAME} tries again ${retryWhen(production.retryAt, overview.timeZone)}.`
        : stoppedNote(production, production.total, overview.timeZone);
    return {
      heading: givenUp ? "Month planning stopped." : "Your month is delayed.",
      intro: givenUp
        ? `${AGENT_NAME} couldn't finish planning your month yet. Open Today to check status; our team has been told.`
        : `${AGENT_NAME} hit a snag before finishing your month. Open Today to check status; he will try again automatically.`,
      statusBox: {
        title: givenUp ? "Month planning stopped" : "Month delayed",
        detail,
      },
      thisMonthValue: formatMonth(
        "stopped",
        "Stopped before planning finished",
      ),
    };
  }

  if (production.state === "blocked") {
    return {
      heading: "Waiting to start your month.",
      intro: `${AGENT_NAME} could not start your month yet. Open Today to check status.`,
      statusBox: {
        title: "Waiting to start your month",
        detail: `Could not start your month yet. ${AGENT_NAME} keeps trying every ten minutes.`,
      },
      thisMonthValue: formatMonth(
        "waiting to start",
        "Waiting to start planning",
      ),
    };
  }

  const hasApproved =
    Boolean(overview.approvedStrategy) || strategyApproved(overview);
  if (production.state === "waiting" && !hasApproved) {
    const detail = `Approve your strategy so ${AGENT_NAME} can plan and schedule your month.`;
    return {
      heading: `${AGENT_NAME} is waiting for your strategy.`,
      intro: detail,
      statusBox: {
        title: "Waiting for approval",
        detail,
      },
      thisMonthValue: formatMonth(
        "waiting for approval",
        "Waiting for approval",
      ),
    };
  }

  return {
    heading: `${AGENT_NAME} is on it.`,
    intro:
      overview.postingMode === "self"
        ? `${AGENT_NAME} makes your month now. Each day's posts wait on your Today page for you to post.`
        : `${AGENT_NAME} makes your month now and posts on your strategy's schedule. Pause or change any post from the calendar.`,
    statusBox: null,
    thisMonthValue: planningMonth
      ? liveProgress || production.state === "planning"
        ? floorLabel
          ? `${floorLabel} (planning now)`
          : "Planning your month now"
        : floorLabel
          ? `${floorLabel} (waiting to start)`
          : "Waiting to start planning"
      : production.total > 0
        ? `${production.total} posts and ads${beyondSuffix}`
        : "",
  };
}

/** One of Launch's two answers: a whole-card radio with a check once picked. */
function ChoiceCard({
  selected,
  title,
  tag,
  detail,
  disabled,
  onSelect,
}: {
  selected: boolean;
  title: string;
  tag?: string;
  detail: string;
  disabled: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      className="ob-choice-card"
      disabled={disabled}
      onClick={onSelect}
    >
      <span className="ob-choice-check" aria-hidden="true">
        {selected ? <Check size={12} /> : null}
      </span>
      <b>
        {title}
        {tag ? <span className="ob-choice-tag">{tag}</span> : null}
      </b>
      <span className="ob-small muted">{detail}</span>
    </button>
  );
}

/**
 * Hiring's last step, once Cuso is paid for: where he posts, and the one
 * thing he needs to start, one of the plan's networks connected. Pressing
 * Launch shows the celebration; Go to Today records the finish and opens the
 * app.
 */
export function LaunchStep({
  setChannelMode,
  setPostingMode,
  onChange,
  overview,
  onConnect,
  onConnectAds,
  onConnectMeasurement,
  onGoToday,
  onCelebratingChange,
  notice = null,
}: LaunchStepProps) {
  const required = strategySocialChannels(overview);
  const optional = optionalChannels(overview);
  const searchOnly = strategyChannels(overview).includes("seo");
  // The newsletter is set up after hiring: say where, so it is not missed.
  const newsletter = strategyChannels(overview).includes("newsletter");
  const plan = overview.approvedStrategy ?? overview.strategy;
  const calendar = overview.strategy?.calendar ?? [];
  const connected = new Set(
    overview.channels
      .filter((channel) => channel.status.toUpperCase() === "ACTIVE")
      .map((channel) => channel.provider.toLowerCase()),
  );
  const sources = onConnectMeasurement ? measurementToConnect(overview) : [];
  const [pending, setPending] = useState<string | null>(null);
  // Undefined until the founder acts: then the return notice no longer shows.
  const [error, setError] = useState<string | null | undefined>(undefined);
  const shownError = error === undefined ? notice : error;
  const [celebrating, setCelebrating] = useState(false);
  const [openingToday, setOpeningToday] = useState(false);
  const [openTodayError, setOpenTodayError] = useState<string | null>(null);
  // Bring any connection error (inline or returning from OAuth) into view.
  const alertRef = useRef<HTMLParagraphElement>(null);
  useScrollIntoViewWhen(alertRef, Boolean(shownError || openTodayError), {
    block: "nearest",
    resetKey: shownError ?? openTodayError,
  });
  const [, startTransition] = useTransition();
  const updateCelebrating = (next: boolean) => {
    if (next && (pending !== null || openingToday)) return;
    setCelebrating(next);
    if (!next) setOpenTodayError(null);
    onCelebratingChange?.(next);
  };
  // One of the plan's networks is enough to start; the rest can follow.
  const waiting =
    required.length > 0 && !required.some((key) => connected.has(key));
  const pieces = (key: string) =>
    calendar.filter((entry) => channelKey(entry.channel) === key).length;
  // cmo-v22: until Core has written the month, each network says its floor.
  const monthFloor =
    plan && calendarIsExamples(plan)
      ? cmoMonthFloor(plan.channels, overview.production.level)
      : null;
  const floor = monthFloor
    ? new Map<string, number>(
        monthFloor.byNetwork.map(({ network, posts }) => [network, posts]),
      )
    : null;
  // While none of the plan's networks is connected the owner picks who posts.
  const choosing =
    Boolean(setPostingMode) &&
    required.length > 0 &&
    !required.some((key) => connected.has(key));
  // Connecting leaves the page, so the pick is kept in this browser too. The
  // state still holds it when storage is refused.
  const [picked, setPicked] = useState<CmoOverview["postingMode"] | null>(null);
  const [stored, store] = useStoredString(
    `cmo-launch-posting:${overview.projectId}`,
  );
  const mode =
    picked ??
    (stored === "cuso" || stored === "self"
      ? stored
      : overview.postingMode === "self"
        ? "self"
        : null);
  const pick = (next: CmoOverview["postingMode"]) => {
    setPicked(next);
    store(next);
  };
  const [launching, setLaunching] = useState(false);
  const week = firstWeekPosts(calendar, required, dayIn(overview.timeZone));
  const weekTotal = [...week.values()].reduce((sum, count) => sum + count, 0);
  const showRows = !choosing || mode === "cuso";

  async function launch() {
    if (!choosing || mode !== "self" || !setPostingMode) {
      updateCelebrating(true);
      return;
    }
    setLaunching(true);
    setError(null);
    try {
      const result = await setPostingMode("self");
      if (result.overview) {
        onChange?.(result.overview);
        updateCelebrating(true);
      } else {
        setError(result.error ?? "Could not save your choice. Try again.");
      }
    } catch {
      setError("Could not save your choice. Try again.");
    } finally {
      setLaunching(false);
    }
  }

  async function openToday() {
    if (openingToday || pending !== null) return;
    setOpeningToday(true);
    setError(null);
    setOpenTodayError(null);
    try {
      await onGoToday();
    } catch (err) {
      if (isNextRedirectError(err)) return;
      setOpeningToday(false);
      setOpenTodayError("Could not open Today. Try again.");
    }
  }

  function connect(key: string) {
    if (openingToday || pending !== null) return;
    setPending(key);
    setError(null);
    setOpenTodayError(null);
    startTransition(async () => {
      try {
        const source = sources.find((item) => item.provider === key);
        const result =
          key === "meta_ads"
            ? await onConnectAds(key, "onboarding")
            : isSocialProvider(key) || key === "tiktok"
              ? await onConnect(key)
              : source && onConnectMeasurement
                ? await onConnectMeasurement(source.provider)
                : { url: null, error: null };
        if (result.url) {
          window.location.assign(result.url);
          return;
        }
        setPending(null);
        setError(result.error);
      } catch {
        setPending(null);
        setError("Could not connect. Try again.");
      }
    });
  }

  if (celebrating) {
    const ads = plan?.ads;
    const { production } = overview;
    const planningMonth =
      Boolean(monthFloor) || production.state === "planning";
    const floorTotal = monthFloor?.total || production.floor?.promised || 0;
    const liveProgress = liveMonthGeneration(overview);
    const celebration = launchCelebrationCopy(
      overview,
      planningMonth,
      floorTotal,
      liveProgress,
    );
    const parkedCount = (production.parkedForChannel ?? []).length;
    const upcomingCount = (production.upcomingForHorizon ?? []).length;
    const horizonDays = production.horizonDays ?? 7;
    const summary = [
      {
        term: upcomingCount > 0 ? `Next ${horizonDays} days` : "This month",
        value:
          upcomingCount > 0 && production.total > 0
            ? `${production.total} ${production.total === 1 ? "post" : "posts"} generating now`
            : celebration.thisMonthValue,
      },
      {
        term: "Planned ahead",
        value:
          upcomingCount > 0
            ? `${upcomingCount} ${upcomingCount === 1 ? "post" : "posts"} (generated automatically ${horizonDays} days ahead)`
            : "",
      },
      {
        term: "Parked for later",
        value:
          parkedCount > 0
            ? `${parkedCount} ${parkedCount === 1 ? "post" : "posts"}`
            : "",
      },
      {
        term: "Ad budget",
        value: ads
          ? ads.monthly > 0
            ? `${money(ads.monthly, ads.currency)} a month`
            : "No ads"
          : "",
      },
      {
        term: "Posting to",
        value: joinNames(
          required.filter((key) => connected.has(key)).map(channelLabel),
        ),
      },
      {
        term: "Who posts",
        value:
          overview.postingMode === "self"
            ? "You, from your Today page. Connect any time and I take over."
            : "",
      },
    ].filter((row) => row.value);
    return (
      <section className="ob-launch ob-launch-done">
        <div className="ob-lead">
          <CusoScene
            scene="launch"
            clip={celebration.statusBox ? "confused" : "backflip"}
            fallback={celebration.statusBox ? "confused" : "correct"}
          />
          <h1 className="ob-h1">{celebration.heading}</h1>
          <p className="muted">{celebration.intro}</p>
        </div>
        <div className="ob-celebration">
          <div className="ob-welcome-card">
            <div className="ob-welcome-video-frame">
              <video
                className="ob-welcome-video"
                src="/welcome/founder-welcome.mp4"
                poster="/welcome/founder-welcome-poster.jpg"
                controls
                playsInline
                preload="metadata"
                aria-label="A quick welcome from Patrick, founder of CMO.XYZ"
              >
                <track kind="captions" />
              </video>
            </div>
            <div className="ob-welcome-note">
              <p className="ob-welcome-kicker">A quick hello from Patrick</p>
              <p className="ob-small muted">
                You&apos;re one of our first users, and that means a lot to us.
                If anything feels off, you have an idea, or you just want to
                talk through your marketing, we&apos;d genuinely love to hear
                from you.
              </p>
              <div className="ob-welcome-links">
                <a
                  href="https://cal.com/patricktobler"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="button button-secondary button-small"
                >
                  <Calendar size={14} aria-hidden="true" />
                  Book a quick chat
                </a>
                <a
                  href="mailto:patrick@sumico.io"
                  className="ob-welcome-email ob-small muted"
                >
                  patrick@sumico.io
                </a>
              </div>
            </div>
          </div>
          <div className="ob-celebration-copy">
            {liveProgress ? (
              <MonthProgressBox progress={liveProgress} />
            ) : celebration.statusBox ? (
              <div className="card live-gen-inline" role="status">
                <div className="live-gen-head">
                  <span className="live-gen-title">
                    <b>{celebration.statusBox.title}</b>
                  </span>
                </div>
                <p className="ob-small muted">{celebration.statusBox.detail}</p>
              </div>
            ) : null}
            {summary.length > 0 ? (
              <dl className="ob-summary">
                {summary.map((row) => (
                  <div key={row.term}>
                    <dt>{row.term}</dt>
                    <dd>{row.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {openTodayError ? (
              <p className="alert" role="alert">
                {openTodayError}
              </p>
            ) : null}
            <button
              type="button"
              className="button ob-wide"
              disabled={openingToday || pending !== null}
              aria-busy={openingToday || undefined}
              onClick={() => void openToday()}
            >
              {openingToday ? (
                <>
                  <Loader2 size={16} className="spin" aria-hidden="true" />
                  Opening Today…
                </>
              ) : (
                <>
                  Go to Today
                  <ArrowRight size={16} aria-hidden="true" />
                </>
              )}
            </button>
            <button
              type="button"
              className="button button-ghost button-small"
              disabled={openingToday}
              onClick={() => updateCelebrating(false)}
            >
              Change settings
            </button>
          </div>
        </div>
      </section>
    );
  }

  const rows = [...required, ...(searchOnly ? ["seo"] : [])];
  // A no to ads on the strategy: no ad account is offered here.
  const noAds = plan?.ads?.monthly === 0;
  // Ads and channels Cuso proposed: add them now or later.
  const later = optional.filter(({ key }) => {
    if (isAds(key) && noAds) return false;
    return isAds(key)
      ? !overview.adProviders.includes(key)
      : !connected.has(key);
  });
  // Only a social network of the plan needs connecting before Launch.
  const accounts = required.length > 0;

  return (
    <section className="ob-launch">
      <div className="ob-lead">
        <CusoScene scene="launch" />
        <h1 className="ob-h1">
          {choosing
            ? "Who posts your first week?"
            : accounts
              ? "One thing, then I start."
              : "Ready when you are."}
        </h1>
        <p className="muted">
          {choosing
            ? weekTotal > 0
              ? `I make all ${weekTotal} ${weekTotal === 1 ? "post" : "posts"} either way, pictures and videos included.`
              : "I make every post either way, pictures and videos included."
            : accounts
              ? "Connect a network and I start posting. Turn Auto-publish off to approve each post first."
              : "I'm making your month now."}
        </p>
      </div>

      {choosing ? (
        <fieldset className="ob-choice">
          <legend className="sr-only">Who posts your first week</legend>
          <ChoiceCard
            selected={mode === "cuso"}
            title={`${AGENT_NAME} posts for you`}
            tag="Recommended"
            detail="Connect your accounts. Each post goes out on time by itself."
            disabled={launching || openingToday}
            onSelect={() => pick("cuso")}
          />
          <ChoiceCard
            selected={mode === "self"}
            title="Post them yourself"
            detail={`No accounts needed. Connect any time and ${AGENT_NAME} takes over.`}
            disabled={launching || openingToday}
            onSelect={() => pick("self")}
          />
        </fieldset>
      ) : null}

      {choosing && mode === "self" ? (
        <ul className="card ob-self">
          <li>
            <Check size={16} aria-hidden="true" />
            <span>
              Each day&apos;s posts wait on your Today page, each with its
              picture or video.
            </span>
          </li>
          <li>
            <Check size={16} aria-hidden="true" />
            <span>
              Post on X opens X with the text. Instagram and TikTok go to your
              phone in one tap.
            </span>
          </li>
          <li>
            <Check size={16} aria-hidden="true" />
            <span>Each morning I email you what to post that day.</span>
          </li>
        </ul>
      ) : null}

      {rows.length > 0 && showRows ? (
        <div className="ob-networks-panel">
          <ul className="card ob-networks">
            {rows.map((key) => {
              const done = connected.has(key);
              const account = overview.channels.find(
                (channel) => channel.provider.toLowerCase() === key,
              );
              const plannedCount = floor ? (floor.get(key) ?? 0) : pieces(key);
              return (
                <li key={key} className="ob-network">
                  <ChannelIcon channel={key} size={22} />
                  <div className="ob-network-text">
                    <p className="ob-network-name">{channelLabel(key)}</p>
                    <p className="ob-small muted">
                      {key === "seo"
                        ? "Page fixes and articles you paste into your site."
                        : choosing && weekTotal > 0
                          ? `${week.get(key) ?? 0} ${(week.get(key) ?? 0) === 1 ? "post" : "posts"} this week`
                          : done
                            ? plannedCount === 0
                              ? "Generates right away"
                              : floor
                                ? `At least ${plannedCount} posts a month · generates right away`
                                : `${plannedCount} ${plannedCount === 1 ? "post" : "posts"} · generates right away`
                            : plannedCount === 0
                              ? "Paused until connected"
                              : floor
                                ? `At least ${plannedCount} posts paused until connected`
                                : `${plannedCount} ${plannedCount === 1 ? "post" : "posts"} paused until connected`}
                    </p>
                  </div>
                  {isSocialProvider(key) && setChannelMode ? (
                    <AutoPublishSwitch
                      provider={key}
                      overview={overview}
                      busy={openingToday}
                      save={async (mode) => {
                        setError(null);
                        try {
                          const result = await setChannelMode(key, mode);
                          if (result.overview) {
                            onChange?.(result.overview);
                            return true;
                          }
                          setError(
                            result.error ??
                              "Could not save your choice. Try again.",
                          );
                        } catch {
                          setError("Could not save your choice. Try again.");
                        }
                        return false;
                      }}
                    />
                  ) : null}
                  {key === "seo" ? (
                    <span className="ob-small muted">Nothing to connect</span>
                  ) : done ? (
                    <span className="ob-connected">
                      <StatusDisc status="ok" />
                      {account?.handle
                        ? `@${account.handle.replace(/^@/, "")}`
                        : "Connected"}
                    </span>
                  ) : (
                    <>
                      {waiting && required.length === 1 ? (
                        <span className="ob-small muted">Needed to start</span>
                      ) : null}
                      <button
                        type="button"
                        className="button button-secondary"
                        disabled={pending !== null || openingToday}
                        onClick={() => connect(key)}
                      >
                        {pending === key ? (
                          <Loader2
                            size={14}
                            className="spin"
                            aria-hidden="true"
                          />
                        ) : null}
                        Connect
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {shownError || openTodayError ? (
        <p ref={alertRef} className="alert" role="alert">
          {shownError
            ? /configured|unavailable|set up/i.test(shownError)
              ? "Connecting accounts isn't available here yet."
              : shownError
            : openTodayError}
        </p>
      ) : null}

      {sources.length > 0 ? (
        <div className="ob-networks-panel">
          <p className="ob-small muted ob-networks-head">
            Optional: show me your numbers, so I learn what works
          </p>
          <ul className="card ob-networks">
            {sources.map((source) => {
              const Icon = SOURCE_ICONS[source.provider];
              return (
                <li key={source.provider} className="ob-network">
                  <span className="ob-network-mark">
                    <Icon size={16} aria-hidden="true" />
                  </span>
                  <div className="ob-network-text">
                    <p className="ob-network-name">{source.name}</p>
                    <p className="ob-small muted">{source.measures}</p>
                  </div>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    aria-label={`Connect ${source.name}`}
                    disabled={pending !== null || openingToday}
                    onClick={() => connect(source.provider)}
                  >
                    {pending === source.provider ? (
                      <Loader2 size={14} className="spin" aria-hidden="true" />
                    ) : null}
                    {source.status === "pending"
                      ? "Finish connecting"
                      : "Connect"}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {later.length > 0 || newsletter ? (
        <div className="ob-later">
          <p className="ob-small muted">
            Add later, here or on the Channels page
          </p>
          {newsletter ? (
            <p className="ob-small muted">
              Newsletter: add your mailing list on the Channels page.{" "}
              {AGENT_NAME} writes each issue for it.
            </p>
          ) : null}
          <div className="ob-later-chips">
            {later.map(({ key, perMonth }) => {
              // What connecting it adds: the plan's own pieces, or Cuso's proposal.
              const gain = perMonth ?? pieces(key);
              const noun =
                channelInfo(key)?.group === "ads"
                  ? gain === 1
                    ? "ad"
                    : "ads"
                  : key === "youtube"
                    ? gain === 1
                      ? "video"
                      : "videos"
                    : gain === 1
                      ? "post"
                      : "posts";
              return (
                <button
                  key={key}
                  type="button"
                  className="button button-secondary button-small"
                  disabled={pending !== null || openingToday}
                  onClick={() => connect(key)}
                >
                  {channelLabel(key)}
                  {gain > 0 ? `, +${gain} ${noun}` : ""}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <p className="ob-small muted">
        {choosing && mode === null
          ? "Pick one. You can change it any time on the Channels page."
          : choosing && mode === "self"
            ? `${AGENT_NAME} only does what your approved strategy says. Nothing goes out without you.`
            : waiting
              ? `Connect ${joinNames(required.map(channelLabel), "or")} to launch.`
              : `${AGENT_NAME} only does what your approved strategy says, and you can disconnect any time.`}
      </p>
      <div className="ob-bar">
        <button
          type="button"
          className="button"
          disabled={
            (choosing
              ? mode === null || (mode === "cuso" && waiting)
              : waiting) ||
            launching ||
            pending !== null ||
            openingToday
          }
          aria-busy={launching || undefined}
          onClick={() => void launch()}
        >
          Launch {AGENT_NAME}
          <ArrowRight size={16} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
