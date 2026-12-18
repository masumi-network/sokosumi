"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import {
  ArrowRight,
  CalendarDays,
  Film,
  Image,
  Images,
  Info,
  PenLine,
  Repeat,
  Sun,
} from "lucide-react";
import { useContext, useMemo, useState } from "react";
import { AGENT_NAME } from "../../lib/agent";
import { foldCopies, formatDay, planWeeks } from "../../lib/calendar";
import { formatMedia } from "../../lib/channels";
import {
  calendarIsExamples,
  describeStageMeasure,
  isUnmeasuredText,
} from "../../lib/strategy";
import { pagePath } from "../../lib/views";
import { CmoPathBaseContext, CmoProjectIdContext } from "../app/view-link";
import { brandStyle, Section } from "../brand-profile";
import { businessDisplayName } from "../business-mark";
import { ChannelIcon } from "../channel-icon";
import { PhoneFeeds } from "../phone-feeds";
import { withoutLabel } from "../showcases";
import {
  Alternatives,
  BeforeAfter,
  FunnelPlan,
  Improvements,
  OfferLadder,
  stageLabel,
} from "../strategy-core";
import {
  APPROACHES,
  ChannelPlan,
  Mix,
  outcomeLine,
  Topics,
} from "../strategy-reveal";

type Strategy = NonNullable<CmoOverview["strategy"]>;
type Entry = Strategy["calendar"][number];
type Card = ReturnType<typeof foldCopies<Entry>>[number];

export type ConnectMeasurement = (
  provider: CmoOverview["measurement"][number]["provider"],
) => Promise<{ url: string | null; error: string | null }>;

export type PlanTab = "plan" | "month" | "results";

export const TABS: { id: PlanTab; label: string }[] = [
  { id: "plan", label: "Your funnel" },
  { id: "month", label: "Your month" },
  { id: "results", label: "How we know it works" },
];

/** Tabs shown for a strategy: hide "Your month" while it only holds example posts. */
export function planTabs(
  strategy: Pick<Strategy, "monthWriter">,
): readonly { id: PlanTab; label: string }[] {
  return calendarIsExamples(strategy)
    ? TABS.filter((tab) => tab.id !== "month")
    : TABS;
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** How many entries "Up first" lists. */
const UP_FIRST = 3;
/** How many cards a day shows before "+N more". */
const DAY_CARDS = 3;

interface PlanPanelProps {
  overview: CmoOverview;
  strategy: Strategy;
  /** Asks Cuso for another strategy; unset once the plan is approved. */
  onAsk?: (text: string, label?: string) => Promise<void>;
}

/**
 * The funnel (each stage's step, goal and channels), where the posts show
 * up, what stops people buying, the mix of posts, the other plans Cuso
 * weighed, the topics and where he works; the rest sits under "Everything in
 * the plan".
 */
export function PlanPanel({ overview, strategy, onAsk }: PlanPanelProps) {
  // Only the signed-in app with an approved plan has an SEO page to open.
  const projectId = useContext(CmoProjectIdContext);
  const pathBase = useContext(CmoPathBaseContext);
  const seoHref =
    projectId && !onAsk ? pagePath("seo", projectId, pathBase) : undefined;
  const stages = strategy.funnel ?? [];
  // A few example posts say nothing about the month's shares yet.
  const examples = calendarIsExamples(strategy);
  const mix = strategy.mix ?? [];
  const alternatives = strategy.alternatives ?? [];
  const [comparing, setComparing] = useState(false);
  const { barrier } = strategy;
  // Masumi chrome for the plan; the founder's brand colours stay off this
  // panel (they used to tint the whole `.bb` via brandStyle — Brand Brain
  // leftover). Phone mockups below still take brandStyle so posts look like
  // theirs.
  return (
    <div className="bb">
      {stages.length > 0 ? (
        <Section title="Your funnel" wide>
          <p className="note">
            How strangers become customers. Every network helps at every step.
          </p>
          <FunnelPlan
            stages={stages}
            calendar={examples ? [] : strategy.calendar}
          />
        </Section>
      ) : null}
      {strategy.calendar.length > 0 ? (
        <Section title="Where it shows up" wide>
          <div style={brandStyle(overview)}>
            <PhoneFeeds overview={overview} strategy={strategy} />
          </div>
        </Section>
      ) : null}
      {barrier ? (
        <Section title="What stops people buying">
          <div className="ob-barrier">
            <p className="ob-statement">{barrier.text}</p>
            {mix[0] ? (
              <p className="muted">
                So most posts {APPROACHES[mix[0].approach].so}.
              </p>
            ) : null}
          </div>
        </Section>
      ) : null}
      {mix.length > 0 ? (
        <Section title="What the posts do">
          <Mix
            mix={mix}
            calendar={strategy.calendar}
            planned={examples}
            business={businessDisplayName(overview)}
          />
          <Topics pillars={strategy.pillars} />
        </Section>
      ) : null}
      {alternatives.length > 0 ? (
        <div className="ob-alts">
          <p>
            I also looked at {alternatives.length} other{" "}
            {alternatives.length === 1 ? "strategy" : "strategies"}.{" "}
            <button
              type="button"
              className="button button-ghost button-small"
              aria-expanded={comparing}
              onClick={() => setComparing(!comparing)}
            >
              {comparing ? "Hide them" : "Compare them"}
            </button>
          </p>
          {comparing ? (
            <Alternatives alternatives={alternatives} onAsk={onAsk} />
          ) : null}
        </div>
      ) : null}
      <Section title={`Where ${AGENT_NAME} works`} wide>
        <ChannelPlan strategy={strategy} seoHref={seoHref} />
      </Section>
      <Everything strategy={strategy} />
    </div>
  );
}

/** The rest of the plan, closed until the founder wants it. */
function Everything({ strategy }: Pick<PlanPanelProps, "strategy">) {
  const improvements = strategy.improvements ?? [];
  const beforeAfter = strategy.beforeAfter ?? [];
  if (
    !strategy.ladder &&
    !strategy.why &&
    improvements.length === 0 &&
    beforeAfter.length === 0
  ) {
    return null;
  }
  return (
    <details className="ob-more">
      <summary>Everything in the strategy</summary>
      {strategy.why ? (
        <Section title="Why this strategy">
          <p>{strategy.why}</p>
        </Section>
      ) : null}
      {strategy.ladder ? (
        <Section title="The offer">
          <OfferLadder ladder={strategy.ladder} />
        </Section>
      ) : null}
      {beforeAfter.length > 0 ? (
        <Section title="Before and after" wide>
          <BeforeAfter rows={beforeAfter} />
        </Section>
      ) : null}
      {improvements.length > 0 ? (
        <Section title="What you can improve">
          <p className="note">
            {AGENT_NAME} doesn't control your pages, prices or checkout. These
            changes would help the funnel most.
          </p>
          <Improvements items={improvements} />
        </Section>
      ) : null}
    </details>
  );
}

interface MonthPanelProps {
  strategy: Strategy;
  onOpen: (entry: Entry) => void;
  /** Before approval: the pieces are topics, made once the plan is approved. */
  pending?: boolean;
}

const MEDIA = {
  video: { icon: Film, label: "Video" },
  images: { icon: Images, label: "Several images" },
  image: { icon: Image, label: "Image" },
} as const;

/** One piece on the calendar: its networks, time, media and title. */
function EntryButton({
  entry,
  channels,
  day,
  pending,
  onOpen,
}: {
  entry: Entry;
  /** Every network the piece goes out on; a short video's copies fold in. */
  channels: string[];
  /** Shows the date too (Up first). */
  day?: boolean;
  pending: boolean;
  onOpen: (entry: Entry) => void;
}) {
  const media = formatMedia(entry.channel, entry.format);
  const Media = media ? MEDIA[media].icon : null;
  return (
    <button
      type="button"
      className={
        pending && entry.status === "idea" ? "ob-entry pending" : "ob-entry"
      }
      onClick={() => onOpen(entry)}
    >
      <span className="ob-entry-meta">
        {channels.map((channel) => (
          <ChannelIcon key={channel} channel={channel} size={12} />
        ))}
        {day
          ? `${formatDay(entry.date, { weekday: "short", day: "numeric", month: "short" })}${entry.time ? ` ${entry.time}` : ""}`
          : (entry.time ?? "")}
        {Media && media ? (
          <Media
            size={12}
            className="ob-entry-media"
            aria-label={MEDIA[media].label}
          />
        ) : null}
      </span>
      <span className="ob-entry-title">
        {withoutLabel(entry.hook ?? entry.title)}
      </span>
    </button>
  );
}

/** What goes out first, then every day of the plan. */
export function MonthPanel({
  strategy,
  onOpen,
  pending = false,
}: MonthPanelProps) {
  const weeks = useMemo(
    () => planWeeks(strategy.calendar),
    [strategy.calendar],
  );
  // A short video on three networks is one card, not three.
  const cards = useMemo(
    () =>
      foldCopies(strategy.calendar).sort((a, b) =>
        `${a.entry.date} ${a.entry.time ?? ""}`.localeCompare(
          `${b.entry.date} ${b.entry.time ?? ""}`,
        ),
      ),
    [strategy.calendar],
  );
  const byDay = useMemo(() => {
    const map = new Map<string, Card[]>();
    for (const card of cards) {
      map.set(card.entry.date, [...(map.get(card.entry.date) ?? []), card]);
    }
    return map;
  }, [cards]);
  const first = cards.slice(0, UP_FIRST);
  const examples = calendarIsExamples(strategy);
  const [openDays, setOpenDays] = useState<ReadonlySet<string>>(new Set());
  const toggleDay = (day: string) =>
    setOpenDays((current) => {
      const next = new Set(current);
      if (!next.delete(day)) next.add(day);
      return next;
    });
  return (
    <div className="ob-month">
      {examples ? (
        <div className="ob-month-pending">
          <Info size={16} aria-hidden="true" />
          <p>
            <b>These are example posts.</b>{" "}
            {pending
              ? "Once you subscribe, I plan every post your plan makes, topic by topic, and keep these in it."
              : "I'm planning every post your plan makes, topic by topic. These stay in it."}
          </p>
        </div>
      ) : pending ? (
        <div className="ob-month-pending">
          <Info size={16} aria-hidden="true" />
          <p>
            <b>These are the topics.</b> Once you approve, I write every post
            and make its pictures and videos.
          </p>
        </div>
      ) : null}
      {first.length > 0 ? (
        <div className="ob-upfirst">
          <h2>Up first</h2>
          <ul>
            {first.map(({ entry, channels }) => (
              <li key={entry.id}>
                <EntryButton
                  entry={entry}
                  channels={channels}
                  day
                  pending={pending}
                  onOpen={onOpen}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="ob-weeks">
        <div className="ob-weekdays" aria-hidden="true">
          {WEEKDAYS.map((day) => (
            <span key={day}>{day}</span>
          ))}
        </div>
        {weeks.map((week, weekIndex) => (
          <div key={week.start} className="ob-week">
            <span className="ob-week-label">Week {weekIndex + 1}</span>
            <div className="ob-days">
              {week.days.map((day) => {
                const entries = byDay.get(day) ?? [];
                const open = openDays.has(day);
                const hidden = entries.length - DAY_CARDS;
                const dayNumber = formatDay(day, { day: "numeric" });
                return (
                  <div
                    key={day}
                    className={
                      entries.length ? "ob-day" : "ob-day ob-day-blank"
                    }
                  >
                    <span className="ob-day-n">
                      <span className="ob-day-short">
                        {dayNumber}
                        {dayNumber === "1"
                          ? ` ${formatDay(day, { month: "short" })}`
                          : ""}
                      </span>
                      <span className="ob-day-long">
                        {formatDay(day, {
                          weekday: "short",
                          day: "numeric",
                          month: "short",
                        })}
                      </span>
                    </span>
                    {(open ? entries : entries.slice(0, DAY_CARDS)).map(
                      ({ entry, channels }) => (
                        <EntryButton
                          key={entry.id}
                          entry={entry}
                          channels={channels}
                          pending={pending}
                          onOpen={onOpen}
                        />
                      ),
                    )}
                    {hidden > 0 ? (
                      <button
                        type="button"
                        className="ob-day-more"
                        aria-expanded={open}
                        onClick={() => toggleDay(day)}
                      >
                        {open ? "Show less" : `+${hidden} more`}
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** What Cuso does on his own schedule; it matches his daily, weekly and monthly runs. */
const RHYTHM = [
  {
    icon: PenLine,
    when: "Once you approve",
    does: "I make the whole month",
    detail:
      "Every post, picture, video and article, scheduled on your accounts.",
  },
  {
    icon: Sun,
    when: "Every day",
    does: "I keep it running",
    detail:
      "I answer comments in your voice, watch the news and send you one line on what went out.",
  },
  {
    icon: Repeat,
    when: "Every Monday",
    does: "I check the numbers",
    detail: "Real numbers only. More of what works, less of what doesn't.",
  },
  {
    icon: CalendarDays,
    when: "Every month",
    does: "I plan the next month",
    detail: "From what worked, toward the same goal.",
  },
];

/** How Cuso works, as four steps on a line, with the owner in control. */
function HowItWorks() {
  return (
    <div className="ob-how">
      <ol className="ob-rhythm">
        {RHYTHM.map(({ icon: Icon, when, does, detail }) => (
          <li key={when}>
            <span className="ob-rhythm-icon" aria-hidden="true">
              <Icon size={16} />
            </span>
            <span className="ob-rhythm-when">{when}</span>
            <b>{does}</b>
            <span className="note">{detail}</span>
          </li>
        ))}
      </ol>
      <p className="note">
        You stay in control: change, pause or undo any post by telling me.
        Complaints and anything sensitive come to you.
      </p>
    </div>
  );
}

/**
 * How the founder will know the plan works: the numbers Cuso tracks at each
 * stage, what he does every day, week and month, and when he changes course.
 */
interface ResultsPanelProps {
  strategy: Strategy;
  /** The plan is approved: the numbers are connected on Results. */
  approved: boolean;
  hasShopify?: boolean;
}

export function ResultsPanel({
  strategy,
  approved,
  hasShopify,
}: ResultsPanelProps) {
  const { objective, measurement } = strategy;
  const stages = strategy.funnel ?? [];
  const rules = measurement?.rules ?? [];
  const tracking = measurement?.tracking ?? [];
  const experiments: NonNullable<
    NonNullable<Strategy["measurement"]>["experiment"]
  >[] = [];
  const seenExperiments = new Set<string>();
  for (const item of [
    ...(measurement?.experiment ? [measurement.experiment] : []),
    ...(measurement?.experiments ?? []),
  ]) {
    const key = `${item.change.trim().toLowerCase()}|${item.expect.trim().toLowerCase()}|${item.judge.trim().toLowerCase()}`;
    if (seenExperiments.has(key)) continue;
    seenExperiments.add(key);
    experiments.push(item);
  }
  return (
    <div className="bb">
      <Section title="How it works" wide>
        <HowItWorks />
      </Section>

      <Section title="The outcome that matters">
        <p className="bb-big">{outcomeLine(strategy)}</p>
        {objective?.target ? (
          <p className="note">
            Target: {objective.target}
            {objective.baseline && !isUnmeasuredText(objective.baseline)
              ? `. Today: ${objective.baseline}`
              : ""}
            {objective.baseline &&
            !isUnmeasuredText(objective.baseline) &&
            objective.baselineBasis === "assumption"
              ? " (my estimate until you tell me the real number)"
              : ""}
            .
          </p>
        ) : null}
      </Section>

      {stages.length > 0 ? (
        <Section title="What I track at each step" wide>
          <ol className="ob-metrics">
            {stages.map((stage) => (
              <li key={stage.stage}>
                <span className="note">{stageLabel(stage.stage)}</span>
                <b>{stage.metric}</b>
                {stage.target ? (
                  <span className="note">{stage.target}</span>
                ) : null}
                <span className="note">
                  {
                    describeStageMeasure(stage, {
                      hasShopify,
                      sourceOfTruth: measurement?.sourceOfTruth,
                      approved,
                    }).value
                  }
                </span>
              </li>
            ))}
          </ol>
          {/* Connecting comes after approval, on Launch and Results. */}
          <p className="note">
            {approved
              ? "Connect Google Analytics, Search Console or Shopify on Results, and I count these from real numbers."
              : "After you approve, connect Google Analytics, Search Console or Shopify, and I count these from real numbers."}
          </p>
        </Section>
      ) : null}

      {rules.length > 0 ? (
        <Section title="When I change course">
          <ul className="ob-rules">
            {rules.map((rule) => (
              <li key={rule.when}>
                <span>{rule.when}</span>
                <ArrowRight size={14} aria-hidden="true" />
                <b>{rule.then}</b>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {measurement?.sourceOfTruth ? (
        <Section title="Where sales are counted">
          <p className="bb-big">{measurement.sourceOfTruth}</p>
        </Section>
      ) : null}

      {experiments.length > 0 ? (
        <Section
          title={
            experiments.length === 1
              ? "This month's test"
              : "This month's tests"
          }
        >
          {experiments.map((experiment, index) => (
            <ul
              key={`${experiment.change}|${experiment.expect}|${experiment.judge}`}
              className="bb-list"
            >
              {experiments.length > 1 ? (
                <li>
                  <span className="note">Test {index + 1}</span>
                </li>
              ) : null}
              <li>
                <b>Change</b>
                <span>{experiment.change}</span>
              </li>
              <li>
                <b>Should move</b>
                <span>{experiment.expect}</span>
              </li>
              <li>
                <b>Judged by</b>
                <span>{experiment.judge}</span>
              </li>
            </ul>
          ))}
        </Section>
      ) : null}

      {tracking.length > 0 ? (
        <Section title="What we set up to measure it">
          <ul className="bb-list">
            {tracking.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}
