"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { ArrowRight, Loader2 } from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { type KeyboardEvent, useRef, useState, useTransition } from "react";
import { useTabFallbackFocus } from "../../hooks/effects/use-tab-fallback-focus";
import { AGENT_NAME } from "../../lib/agent";
import { changeIdeas } from "../../lib/change-ideas";
import { formatMedia } from "../../lib/channels";
import { calendarIsExamples, strategyApproved } from "../../lib/strategy";
import { WriteNewStrategy } from "../app/write-new-strategy";
import { CusoVideo } from "../cuso-video";
import { EntrySheet } from "../entry-sheet";
import {
  ShareStrategyButton,
  type ShareStrategyResult,
} from "../share-strategy-button";
import { AdsChoice } from "../strategy-core";
import { outcomeLine } from "../strategy-reveal";
import { SubmitButton } from "../submit-button";
import type { SkipSubscription, StartTopUp } from "../top-up";
import {
  Checklist,
  type ChecklistItem,
  EXAMPLE_PLANNING_PHASES,
  INITIAL_PLANNING_PHASES,
  PLANNING_PHASES,
  useElapsed,
  workNow,
} from "./checklist";
import { CusoScene, ONBOARDING_CUSO_SIZE } from "./cuso-scene";
import {
  MonthPanel,
  PlanPanel,
  type PlanTab,
  planTabs,
  ResultsPanel,
  TABS,
} from "./plan-tabs";
import {
  type Answer,
  QuestionCard,
  RetryButton,
  useAnswers,
} from "./questions";
import { Refusal } from "./refusal";
import { onboardingOutOfCredits, type PlanPhase, planUnfitted } from "./step";
import { StrategyDeck } from "./strategy-deck";
import { GoalBlock } from "./tiles";

type Strategy = NonNullable<CmoOverview["strategy"]>;
type Entry = Strategy["calendar"][number];
type Work = NonNullable<CmoOverview["work"]>;
type Step = Work["steps"][number];

/** Next tab index for arrow / Home / End keys; null when the key is unrelated. */
export function planTabAfterKey(
  event: Pick<KeyboardEvent<HTMLButtonElement>, "key">,
  index: number,
  count = TABS.length,
): number | null {
  if (count <= 0) return null;
  if (event.key === "ArrowRight" || event.key === "ArrowDown") {
    return (index + 1) % count;
  }
  if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
    return (index - 1 + count) % count;
  }
  if (event.key === "Home") return 0;
  if (event.key === "End") return count - 1;
  return null;
}

const DAY_MS = 86_400_000;
/** Matches CMO_STRATEGY_EXAMPLES.min in packages/soko-bot. */
const MIN_EXAMPLE_POSTS = 3;
/** Matches Core's cmoCalendarWeeks >= 4 review gate. */
const FULL_MONTH_WEEKS = 4;
const PROMISES_VIDEO = /\b(videos?|shorts|reels?|clips?)\b/i;
const VIDEO_ONLY_NETWORKS = ["youtube", "tiktok"];

/** Weeks spanned by non-skipped calendar entries (0..4), matching Core's cmoCalendarWeeks. */
function savedCalendarWeeks(calendar: Strategy["calendar"]): number {
  const days = calendar
    .filter((entry) => entry.status !== "skipped")
    .map((entry) => Date.parse(entry.date))
    .filter(Number.isFinite);
  if (days.length === 0) return 0;
  const span = (Math.max(...days) - Math.min(...days)) / DAY_MS;
  return Math.min(FULL_MONTH_WEEKS, Math.floor(span / 7) + 1);
}

function goesOutOn(entry: Entry, network: string): boolean {
  const key = network.toLowerCase();
  return (
    entry.channel.toLowerCase() === key ||
    (entry.alsoOn ?? []).some((item) => item.toLowerCase() === key)
  );
}

function isVideoEntry(entry: Entry): boolean {
  return formatMedia(entry.channel, entry.format) === "video";
}

function hasMissingFunnelVideo(
  strategy: Strategy,
  live: readonly Entry[],
): boolean {
  const planned = new Set(
    strategy.channels.map((channel) => channel.channel.toLowerCase()),
  );
  const videoOn = (key: string) =>
    live.some((entry) => isVideoEntry(entry) && goesOutOn(entry, key));
  for (const stage of strategy.funnel ?? []) {
    for (const play of stage.plays ?? []) {
      const key = play.channel.toLowerCase();
      if (planned.has(key) && PROMISES_VIDEO.test(play.what) && !videoOn(key)) {
        return true;
      }
    }
  }
  return VIDEO_ONLY_NETWORKS.some((key) => planned.has(key) && !videoOn(key));
}

/**
 * Whether the strategy's calendar holds enough saved coverage to move past
 * writing into final checks. Prefers Core's authoritative
 * `strategyCalendarIncomplete` flag (which uses `cmoPromiseGaps` and the bot's
 * version rules, catching missing weeks, shortfalls, and missing funnel-promised
 * videos during finish turns), falling back to calendar inspection when absent.
 */
function calendarComplete(
  strategy: Strategy | null,
  strategyShort: CmoOverview["strategyShort"] = null,
  calendarIncomplete?: boolean,
): boolean {
  if (!strategy) return false;
  const live = strategy.calendar.filter((entry) => entry.status !== "skipped");
  if (live.length === 0) return false;
  if (calendarIncomplete === true) return false;
  if (calendarIncomplete === false) return true;
  if (calendarIsExamples(strategy)) {
    return live.length >= MIN_EXAMPLE_POSTS;
  }
  if (strategyShort) return false;
  if (savedCalendarWeeks(live) < FULL_MONTH_WEEKS) return false;
  return !hasMissingFunnelVideo(strategy, live);
}

function hasStrategyCore(strategy: Strategy | null): boolean {
  if (!strategy) return false;
  return (
    strategy.channels.length > 0 ||
    strategy.pillars.length > 0 ||
    (strategy.funnel?.length ?? 0) > 0 ||
    strategy.summary.trim().length > 0
  );
}

/**
 * The planning checklist, strictly forward-only in three paced phases from real
 * Core tool calls and saved strategy fields: reviewing brand and channels ->
 * writing strategy and calendar coverage -> final checks until the turn ends.
 */
export function planningChecklist(
  steps: Step[],
  strategy: Strategy | null,
  running: boolean,
  strategyShort: CmoOverview["strategyShort"] = null,
  calendarIncomplete?: boolean,
): ChecklistItem[] {
  const phases = !strategy
    ? INITIAL_PLANNING_PHASES
    : calendarIsExamples(strategy)
      ? EXAMPLE_PLANNING_PHASES
      : PLANNING_PHASES;
  const hasCalendarDone = calendarComplete(
    strategy,
    strategyShort,
    calendarIncomplete,
  );
  const hasCore =
    hasCalendarDone ||
    Boolean(strategy && strategy.calendar.length > 0) ||
    hasStrategyCore(strategy);
  const hasStrategyStep = steps.some((step) => step.kind === "strategy");
  const startedWriting = hasCore || hasStrategyStep;
  const completed = hasCalendarDone
    ? running
      ? 2
      : 3
    : startedWriting
      ? 1
      : 0;
  return phases.map((phase, index) => ({
    label: phase.label,
    state:
      index < completed
        ? "done"
        : index === completed && running
          ? "working"
          : "next",
  }));
}

const ANSWER_WORDS: Record<string, string> = {
  yes: "Yes",
  no: "No",
  unsure: "Not sure",
  "": "Not answered",
};

interface PlanStepProps {
  overview: CmoOverview;
  phase: PlanPhase;
  /** Cuso writes or changes the plan; a refusal comes back as text. */
  onRequest: (note?: string) => Promise<string | null>;
  /** The owner's own monthly ad budget; a refusal comes back as text. */
  onSetAds: (monthly: number) => Promise<string | null>;
  onAnswer: (
    questionId: string,
    answer: Answer,
    note?: string,
  ) => Promise<void>;
  /** A no changed something: Cuso fits the plan to the answers. */
  onUpdate: () => Promise<string | null>;
  onApprove: () => Promise<void>;
  /** The plan was just requested: wait for Cuso's work to show up. */
  starting?: boolean;
  /** Refusal or error from an automatic strategy start attempt, shown beside retry. */
  initialRefusal?: string | null;
  /** Set when the founder opened the plan again: leads on to where they were. */
  ahead?: { label: string; onClick: () => void };
  /** The top-up checkout; left out or null when this Cuso may not top up. */
  topUp?: StartTopUp | null;
  /** The plan checkout, set when Cuso is paused without a CMO plan. */
  subscribe?: StartTopUp | null;
  /** Continues without a subscription, for a tester Core allows it. */
  skip?: SkipSubscription | null;
  /** Mints a public link so the founder can share this strategy with teammates. */
  onShare?: () => Promise<ShareStrategyResult>;
}

/**
 * The plan in one place: Cuso writing it, then the goal, his assumptions to
 * check, the plan itself, the month and how the founder will know it works.
 * While Cuso writes or changes it, the plan stays on screen and fills in.
 */
export function PlanStep(props: PlanStepProps) {
  const {
    overview,
    phase,
    onRequest,
    topUp = null,
    subscribe = null,
    skip = null,
  } = props;
  if (phase === "planning") {
    return (
      <Planning
        overview={overview}
        starting={props.starting ?? false}
        onRetry={() => onRequest()}
        topUp={topUp}
        subscribe={subscribe}
        skip={skip}
      />
    );
  }
  if (phase === "writing-needed" || !overview.strategy) {
    return (
      <WriteNeeded
        overview={overview}
        initialRefusal={props.initialRefusal ?? null}
        onWrite={() => onRequest()}
        topUp={topUp}
        subscribe={subscribe}
        skip={skip}
      />
    );
  }
  return <PlanReview {...props} />;
}

interface PlanningProps {
  overview: CmoOverview;
  starting: boolean;
  onRetry: () => Promise<string | null>;
  topUp: StartTopUp | null;
  subscribe: StartTopUp | null;
  skip: SkipSubscription | null;
}

/** The first plan is being written: the checklist, and the way to try again. */
function Planning({
  overview,
  starting,
  onRetry,
  topUp,
  subscribe,
  skip,
}: PlanningProps) {
  const work = overview.work;
  const running =
    starting ||
    ((work?.kind === "strategy" || work?.kind === "research") &&
      work.status === "running");
  const noCredits = !running && onboardingOutOfCredits(overview);
  const elapsed = useElapsed(work?.startedAt, running);
  const steps = work?.kind === "strategy" ? work.steps : [];
  const checklist = planningChecklist(
    steps,
    overview.strategy ?? null,
    running,
    overview.strategyShort ?? null,
    overview.strategyCalendarIncomplete,
  );
  return (
    <section className="ob-wait">
      <div className="ob-lead">
        {running ? (
          <CusoScene
            scene="writing"
            now={workNow(steps, checklist) ?? "Getting started"}
          />
        ) : (
          <CusoVideo
            clip="confused"
            fallback="confused"
            alt={`${AGENT_NAME} stopped`}
            size={ONBOARDING_CUSO_SIZE}
          />
        )}
        <h1 className="ob-h1">
          {running ? "Writing your strategy" : "Writing stopped"}
        </h1>
        {noCredits ? (
          <Refusal
            text="credits"
            topUp={topUp}
            subscribe={subscribe}
            skip={skip}
          />
        ) : (
          <p className="muted">
            {running
              ? overview.strategy
                ? calendarIsExamples(overview.strategy)
                  ? `Your plan and a few example posts. This takes a few minutes.`
                  : `Every post and ad ${AGENT_NAME} will make, and when. This takes a few minutes.`
                : `Your strategy and first posts. This takes a few minutes.`
              : `Nothing was lost. Try again and I start over.`}
          </p>
        )}
        {elapsed ? <p className="ob-small muted num">{elapsed}</p> : null}
        <Checklist items={checklist} />
        {running ? null : (
          <RetryButton
            onRetry={onRetry}
            topUp={topUp}
            subscribe={subscribe}
            skip={skip}
          />
        )}
      </div>
    </section>
  );
}

interface WriteNeededProps {
  overview: CmoOverview;
  initialRefusal?: string | null;
  onWrite: () => Promise<string | null>;
  topUp: StartTopUp | null;
  subscribe: StartTopUp | null;
  skip: SkipSubscription | null;
}

/** Brand is confirmed and nothing writes the plan: one button does. */
function WriteNeeded({
  overview,
  initialRefusal = null,
  onWrite,
  topUp,
  subscribe,
  skip,
}: WriteNeededProps) {
  const [pending, startTransition] = useTransition();
  const [refusal, setRefusal] = useState<string | null>(initialRefusal);
  const shownRefusal = refusal ?? initialRefusal;
  return (
    <section className="ob-wait">
      <div className="ob-lead">
        <CusoScene scene="planning" />
        <h1 className="ob-h1">Ready to write your strategy</h1>
        <p className="muted">
          I build it from your Brand Brain and your answers.
        </p>
        <button
          type="button"
          className="button"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              try {
                setRefusal(await onWrite());
              } catch {
                setRefusal("That didn't go through. Try again in a moment.");
              }
            })
          }
        >
          {pending ? "Starting…" : "Write my strategy"}
          {pending ? null : <ArrowRight size={16} aria-hidden="true" />}
        </button>
        {shownRefusal ? (
          <Refusal
            text={shownRefusal}
            topUp={topUp}
            subscribe={subscribe}
            skip={skip}
          />
        ) : null}
      </div>
    </section>
  );
}

interface PlanReviewProps extends Omit<PlanStepProps, "phase" | "starting"> {
  /** Shows the plan as it stands: no answers, pace, budget or approval. */
  readOnly?: boolean;
}

/** The goal, what was checked and the plan's tabs; reused by the app's Strategy page. */
export function PlanReview({
  overview,
  readOnly = false,
  onRequest,
  onSetAds,
  onAnswer,
  onUpdate,
  onApprove,
  ahead,
  topUp = null,
  subscribe = null,
  skip = null,
  onShare,
}: PlanReviewProps) {
  const strategy = overview.strategy as Strategy;
  const tabs = planTabs(strategy);
  const [tab, selectTab] = useState<PlanTab>("plan");
  const [tabFallbackCount, setTabFallbackCount] = useState(0);
  const tabAvailable = tabs.some((candidate) => candidate.id === tab);
  const activeTab: PlanTab = tabAvailable ? tab : "plan";
  if (!tabAvailable) {
    // Commit the fallback so restoring "Your month" later keeps "Your funnel" selected.
    selectTab("plan");
    setTabFallbackCount((count) => count + 1);
  }
  // The plan's detail, folded until asked for. On the app's Strategy page
  // the plan is the page, so it starts open.
  const [full, setFull] = useState(readOnly);
  const fullHead = useRef<HTMLHeadingElement>(null);
  const tabListRef = useRef<HTMLDivElement>(null);
  const tabPanelRef = useRef<HTMLDivElement>(null);
  const fallbackTabRef = useRef<HTMLButtonElement>(null);
  useTabFallbackFocus({
    fallbackCount: tabFallbackCount,
    enabled: full,
    tabListRef,
    panelRef: tabPanelRef,
    fallbackTabRef,
  });
  const [open, setOpen] = useState<Entry | null>(null);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  // The change on its way to Cuso, in a few words.
  const [sending, setSending] = useState<string | null>(null);
  const changing = sending !== null;
  const [going, startGoing] = useTransition();
  const [refusal, setRefusal] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const work = overview.work;
  const writing = work?.kind === "strategy" && work.status === "running";
  // The plan arrives in one save; only a change can stop half way.
  const stopped =
    work?.kind === "strategy" && work.status === "failed" && asked !== null;
  const busy = writing || changing;
  // From the tap until the new plan lands, the old one is not shown as if it held.
  const replanning = sending ?? (writing && asked ? asked : null);
  const changes = strategy.changes ?? [];
  const fitted = strategy.fitted ?? [];
  const approved = strategyApproved(overview);
  const locked = readOnly || approved;
  const [questions, answer] = useAnswers(strategy.questions ?? [], onAnswer);
  const answered = questions.map((question) => question.answer !== undefined);
  const firstOpen = answered.indexOf(false);
  // The question being edited via "Change answers", by id so refreshed lists never drift.
  const [questionAt, setQuestionAt] = useState<string | null>(null);
  const atIndex = questions.findIndex((question) => question.id === questionAt);
  const askingQuestion = atIndex !== -1 || firstOpen !== -1;
  const questionIndex = atIndex !== -1 ? atIndex : Math.max(firstOpen, 0);
  const currentQuestion = questions[questionIndex];
  // A no is fitted once Cuso has changed the plan; until then, update it.
  const unfitted = planUnfitted({
    ...overview,
    strategy: { ...strategy, questions },
  });

  // Plain async, not a transition: React holds a transition's state updates
  // until it ends, and the re-planning screen must show on the tap. A refusal
  // throws so the control that asked can stay open.
  async function send(label: string, run: () => Promise<string | null>) {
    setSending(label);
    window.scrollTo({ top: 0, behavior: "smooth" });
    try {
      const refused = await run();
      setRefusal(refused);
      if (refused) throw new Error(refused);
      setAsked(label);
    } finally {
      setSending(null);
    }
  }

  function requestChange(text: string) {
    const request = text.trim();
    if (!request) return;
    send(request, () => onRequest(request)).then(
      () => {
        setNote("");
        setAsking(false);
      },
      () => {},
    );
  }

  // Same path as a change, and not in a transition (which would hold the
  // waiting screen back): the plan waits while Cuso refits it.
  const update = () => {
    setRefusal(null);
    send("Fitting your strategy to your answers", onUpdate).catch(() => {});
  };

  const isChange = Boolean(asked || work?.change);
  const reviewSteps = work?.kind === "strategy" ? work.steps : [];
  const reviewWritingNow = writing
    ? isChange
      ? "Changing your strategy"
      : (workNow(
          reviewSteps,
          planningChecklist(
            reviewSteps,
            strategy,
            true,
            overview.strategyShort ?? null,
            overview.strategyCalendarIncomplete,
          ),
        ) ?? "Running final checks")
    : null;

  // Before approval one line says what approving does; while final checks or a
  // change run, explain that the owner can already read the slides while
  // Approve waits for Cuso to finish.
  const line = approved
    ? null
    : writing
      ? isChange
        ? `You can read the strategy while ${AGENT_NAME} applies your change. Approve unlocks when he finishes.`
        : "You can read through your strategy now. Approve unlocks as soon as final checks finish."
      : "Nothing goes out until you approve.";
  // The short goal is the headline.
  const sentence = strategy.idea?.sentence ?? strategy.summary;
  const goal = outcomeLine(strategy) || firstClause(sentence);

  const primary = ahead ? (
    <button type="button" className="button" onClick={ahead.onClick}>
      Continue to {ahead.label}
      <ArrowRight size={16} aria-hidden="true" />
    </button>
  ) : locked ? null : !overview.viewerCanApprove && !unfitted ? (
    <p className="muted">An owner or admin approves the strategy.</p>
  ) : (
    <button
      type="button"
      className="button"
      disabled={going || busy}
      onClick={() => {
        setRefusal(null);
        if (unfitted) {
          update();
          return;
        }
        // A refused approval (a new version on its way) stays here.
        startGoing(async () => {
          try {
            await onApprove();
          } catch {
            setRefusal("That didn't go through. Try again in a moment.");
          }
        });
      }}
    >
      {going ? (
        "Approving…"
      ) : writing ? (
        <>
          <Loader2 size={16} className="spin" aria-hidden="true" />
          {isChange ? `${AGENT_NAME} is changing it` : "Final checks running"}
        </>
      ) : (
        <>
          {unfitted ? "Update strategy" : "Approve strategy"}
          <ArrowRight size={16} aria-hidden="true" />
        </>
      )}
    </button>
  );

  const ads = strategy.ads;
  // A no the plan already follows is only kept; anything else re-plans.
  async function setAds(monthly: number) {
    if (monthly === 0 && ads?.monthly === 0) {
      const refused = await onSetAds(0);
      setRefusal(refused);
      if (refused) throw new Error(refused);
      return;
    }
    await send(
      monthly > 0 ? `Ad budget: USD ${monthly} a month` : "No ads",
      () => onSetAds(monthly),
    );
  }
  // An approval covers what the owner said yes or no to, not what stayed open.
  const answers = approved
    ? questions.filter(
        (question) => question.answer === "yes" || question.answer === "no",
      )
    : questions;

  return (
    <section className="ob-plan">
      <div className="ob-lead">
        {/* Cuso leads the hiring step; the app's Strategy page has its own head. */}
        {readOnly ? null : (
          <CusoScene scene="planning" now={reviewWritingNow} />
        )}
        {readOnly || !line ? null : <p className="muted">{line}</p>}
      </div>

      {asking && !locked ? (
        <div>
          <form
            className="card ob-change"
            onSubmit={(event) => {
              event.preventDefault();
              // The field's own value: autofill or a pasted fill can leave
              // it there without an input event reaching the state.
              const typed = String(
                new FormData(event.currentTarget).get("change") ?? "",
              );
              setNote(typed);
              requestChange(typed);
            }}
          >
            <label htmlFor="ob-change-input">
              Tell {AGENT_NAME} what to change
            </label>
            <div className="ob-change-row">
              <input
                id="ob-change-input"
                name="change"
                ref={input}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="e.g. “More videos, fewer text posts”"
                disabled={busy}
              />
              <SubmitButton className="button button-secondary">
                {changing ? (
                  <Loader2 size={14} className="spin" aria-hidden="true" />
                ) : null}
                Change it
              </SubmitButton>
            </div>
            <div className="ob-ideas">
              {changeIdeas(overview).map((idea) => (
                <button
                  key={idea}
                  type="button"
                  className="button button-secondary button-small"
                  disabled={busy}
                  onClick={() => {
                    setNote(idea);
                    input.current?.focus();
                  }}
                >
                  {idea}
                </button>
              ))}
            </div>
            <p className="ob-small muted">
              Or start over: {AGENT_NAME} writes a whole new strategy from your
              Brand Brain.{" "}
              <button
                type="button"
                className="sc-link"
                disabled={busy}
                onClick={() => {
                  setRefusal(null);
                  send("Writing your strategy again", () => onRequest()).catch(
                    () => {},
                  );
                }}
              >
                Write a new strategy
              </button>
            </p>
          </form>
        </div>
      ) : null}

      {refusal ? (
        <Refusal
          text={refusal}
          topUp={topUp}
          subscribe={subscribe}
          skip={skip}
        />
      ) : null}
      {stopped ? (
        <p className="alert" role="alert">
          {asked
            ? "That change didn't go through. Ask again."
            : `${AGENT_NAME} stopped before he finished. Ask him to finish the strategy.`}
        </p>
      ) : null}

      {replanning ? (
        <div>
          <div className="ob-replanning" role="status">
            <Loader2 size={20} className="spin" aria-hidden="true" />
            <p className="ob-value">{AGENT_NAME} is re-planning your month</p>
            <p className="muted">
              {/[.?!]$/.test(replanning) ? replanning : `${replanning}.`} About
              two minutes; your new strategy opens here.
            </p>
          </div>
        </div>
      ) : null}

      <div className="ob-plan-body" hidden={replanning !== null}>
        {/* The goal alone: Who, offer and channels live in the Strategy Deck below. */}
        <GoalBlock label="The goal" headline goal={goal} />

        <StrategyDeck
          overview={overview}
          strategy={strategy}
          goal={goal}
          onAsk={
            locked
              ? undefined
              : (text, label) => send(label ?? text, () => onRequest(text))
          }
          onOpenEntry={setOpen}
          onOpenFull={
            full
              ? undefined
              : () => {
                  setFull(true);
                  fullHead.current?.scrollIntoView({ behavior: "smooth" });
                }
          }
        />

        {fitted.length > 0 && !writing ? (
          <div className="card ob-changed">
            <h2>Less than Cuso planned</h2>
            <p className="note">
              Cuso could not fill the whole month, so these networks post less
              than he first wrote:
            </p>
            <ul className="ob-list">
              {fitted.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {changes.length > 0 && !writing ? (
          <div className="card ob-changed">
            <h2>What changed</h2>
            <ul className="ob-list">
              {changes.map((change) => (
                <li key={change}>{change}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {approved && !readOnly ? (
          // An approved strategy before the first plan: the owner can still
          // start over (NMKR, 2026-11-23, had no way back from Subscribe).
          // What that cancels is said in the confirm step, not on the page.
          <WriteNewStrategy
            overview={overview}
            explain={`${AGENT_NAME} writes a whole new strategy from your Brand Brain, and you approve it before you pick a plan. Then this one's posts that have not gone out are canceled.`}
            onWriteNew={() =>
              send("Writing your strategy again", () => onRequest()).then(
                () => null,
                // send shows the refusal itself.
                () => null,
              )
            }
          />
        ) : null}
        {locked ? (
          <>
            {answers.length > 0 ? (
              <div className="card ob-checks">
                <h2>{approved ? "What you approved" : "Your answers"}</h2>
                <ul className="ob-approved">
                  {answers.map((question) => (
                    <li key={question.id}>
                      {question.question}{" "}
                      <b>{ANSWER_WORDS[question.answer ?? ""]}</b>
                      {question.answer === "no" && question.note
                        ? `: ${question.note}`
                        : ""}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {/* Ads stay the owner's Yes or No after approval too (NMKR, 2026-11-24). */}
            {ads ? (
              <div className="card ob-checks">
                <div className="ob-budget">
                  <AdsChoice
                    // A new version resets the choice to what it holds.
                    key={overview.strategyVersion?.id}
                    ads={ads}
                    approved={approved}
                    onSetAds={overview.viewerCanApprove ? setAds : undefined}
                  />
                </div>
              </div>
            ) : null}
          </>
        ) : (
          <>
            {questions.length > 0 ? (
              askingQuestion && currentQuestion ? (
                <QuestionCard
                  key={currentQuestion.id}
                  topic="Strategy check"
                  question={currentQuestion}
                  index={questionIndex}
                  answered={answered}
                  sizeTo={questions.map((item) => item.question)}
                  onAnswer={async (value, text) => {
                    const editing = atIndex !== -1;
                    if (editing) {
                      setQuestionAt(questions[questionIndex + 1]?.id ?? null);
                    }
                    try {
                      await answer(currentQuestion.id, value, text);
                    } catch (error) {
                      if (editing) setQuestionAt(currentQuestion.id);
                      throw error;
                    }
                  }}
                />
              ) : (
                <div className="card ob-checks">
                  <div className="ob-checks-done">
                    <p>
                      {questions.length === 1
                        ? "1 question answered"
                        : `All ${questions.length} questions answered`}
                    </p>
                    <button
                      type="button"
                      className="button button-ghost button-small"
                      onClick={() => setQuestionAt(questions[0]?.id ?? null)}
                    >
                      Change answers
                    </button>
                  </div>
                  {unfitted ? (
                    <div className="ob-unfitted" role="status">
                      <p>This strategy does not show your latest answer yet.</p>
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy}
                        onClick={update}
                      >
                        Update strategy
                      </button>
                    </div>
                  ) : null}
                </div>
              )
            ) : null}
            {askingQuestion && currentQuestion && unfitted ? (
              <div className="card ob-checks">
                <div className="ob-unfitted" role="status">
                  <p>This strategy does not show your latest answer yet.</p>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    disabled={busy}
                    onClick={update}
                  >
                    Update strategy
                  </button>
                </div>
              </div>
            ) : null}
            {ads ? (
              <div className="card ob-checks">
                <div className="ob-budget">
                  <AdsChoice
                    key={overview.strategyVersion?.id}
                    ads={ads}
                    onSetAds={setAds}
                  />
                </div>
              </div>
            ) : null}
          </>
        )}

        <div className="ob-fullplan" data-open={full}>
          <h2 ref={fullHead} className="ob-fullplan-head">
            <button
              type="button"
              aria-expanded={full}
              aria-controls="ob-fullplan-body"
              onClick={() => setFull(!full)}
            >
              <span>The full strategy</span>
              <span className="ob-small">
                {tabs.map((candidate) => candidate.label).join(" · ")}
              </span>
            </button>
          </h2>
          {/* Stays mounted, so opening only has to grow it. */}
          <MotionConfig reducedMotion="user">
            <motion.div
              id="ob-fullplan-body"
              className="ob-fullplan-body"
              inert={!full}
              initial={false}
              animate={{ height: full ? "auto" : 0, opacity: full ? 1 : 0 }}
              transition={{ type: "spring", bounce: 0, duration: 0.5 }}
            >
              <div
                ref={tabListRef}
                className="ob-tabs"
                role="tablist"
                aria-label="Strategy"
              >
                {tabs.map((candidate, index) => (
                  <button
                    key={candidate.id}
                    ref={candidate.id === "plan" ? fallbackTabRef : undefined}
                    type="button"
                    role="tab"
                    id={`ob-tab-${candidate.id}`}
                    aria-selected={activeTab === candidate.id}
                    aria-controls={`ob-tabpanel-${candidate.id}`}
                    tabIndex={activeTab === candidate.id ? 0 : -1}
                    onClick={() => selectTab(candidate.id)}
                    onKeyDown={(event) => {
                      const next = planTabAfterKey(event, index, tabs.length);
                      if (next === null) return;
                      event.preventDefault();
                      const nextTab = tabs[next]!;
                      selectTab(nextTab.id);
                      document.getElementById(`ob-tab-${nextTab.id}`)?.focus();
                    }}
                  >
                    {candidate.label}
                  </button>
                ))}
              </div>
              <div
                ref={tabPanelRef}
                className="ob-tabpanel"
                role="tabpanel"
                id={`ob-tabpanel-${activeTab}`}
                aria-labelledby={`ob-tab-${activeTab}`}
              >
                {activeTab === "plan" ? (
                  <PlanPanel
                    overview={overview}
                    strategy={strategy}
                    onAsk={
                      locked
                        ? undefined
                        : (text, label) =>
                            send(label ?? text, () => onRequest(text))
                    }
                  />
                ) : activeTab === "month" ? (
                  <MonthPanel
                    strategy={strategy}
                    onOpen={setOpen}
                    pending={!approved}
                  />
                ) : (
                  <ResultsPanel
                    strategy={strategy}
                    approved={approved}
                    hasShopify={overview.measurement.some(
                      (item) => item.provider === "shopify",
                    )}
                  />
                )}
              </div>
              <button
                type="button"
                className="button button-ghost button-small ob-fullplan-hide"
                onClick={() => {
                  setFull(false);
                  // The body goes inert, so focus moves to the row that reopens it.
                  fullHead.current?.querySelector("button")?.focus({
                    preventScroll: true,
                  });
                  fullHead.current?.scrollIntoView({
                    block: "center",
                    behavior: window.matchMedia(
                      "(prefers-reduced-motion: reduce)",
                    ).matches
                      ? "auto"
                      : "smooth",
                  });
                }}
              >
                Hide the full strategy
              </button>
            </motion.div>
          </MotionConfig>
        </div>
      </div>

      {locked && !primary && (!onShare || readOnly) ? null : (
        <div className="ob-bar">
          {onShare && !readOnly ? (
            <ShareStrategyButton onShare={onShare} disabled={busy} />
          ) : null}
          {locked ? null : (
            <button
              type="button"
              className="button button-secondary"
              aria-expanded={asking}
              disabled={busy}
              onClick={() => {
                setAsking(!asking);
                if (!asking) window.setTimeout(() => input.current?.focus(), 0);
              }}
            >
              Ask for a change
            </button>
          )}
          {primary}
        </div>
      )}

      <AnimatePresence>
        {open ? (
          <EntrySheet
            entry={open}
            media={overview.media.find((item) => item.entryId === open.id)}
            onClose={() => setOpen(null)}
          />
        ) : null}
      </AnimatePresence>
    </section>
  );
}

/** "We'll reach X, show Y, and invite Z." → "We'll reach X". */
function firstClause(text: string): string {
  const clause = text.split(/[,;.]/)[0]?.trim() ?? text;
  return clause || text;
}
