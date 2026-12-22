"use client";

import { META_ADS_OFFERED } from "@sokosumi/utils";
import { managedBudget } from "../lib/ads";
import { AGENT_NAME } from "../lib/agent";
import "./strategy-core.css";

import type { CmoOverview } from "@sokosumi/core-client";
import {
  ArrowRight,
  ChartLine,
  Loader2,
  Search,
  ShoppingBag,
} from "lucide-react";
import { useId, useState, useTransition } from "react";

import { channelLabel } from "../lib/calendar";
import { channelKey } from "../lib/channels";
import { stageShares } from "../lib/strategy";
import { ChannelIcon } from "./channel-icon";
import { StatusText } from "./status";

type Strategy = NonNullable<CmoOverview["strategy"]>;
type Stage = NonNullable<Strategy["funnel"]>[number];
type Source = CmoOverview["measurement"][number];

export const SOURCE_ICONS = {
  google_analytics: ChartLine,
  google_search_console: Search,
  shopify: ShoppingBag,
} as const;

/** The other strategies Cuso weighed; one tap asks him to switch. */
export function Alternatives({
  alternatives,
  onAsk,
}: {
  alternatives: NonNullable<Strategy["alternatives"]>;
  onAsk?: (text: string, label?: string) => Promise<void>;
}) {
  // Plain state, not a transition: the host shows its re-planning screen at
  // once, and a refusal stays here instead of throwing.
  const [picked, setPicked] = useState<string | null>(null);
  const switching = picked !== null;
  return (
    <ul className="sc-alts">
      {alternatives.map((alternative) => (
        <li key={alternative.sentence}>
          <p>{alternative.sentence}</p>
          <p className="note">{alternative.why}</p>
          {onAsk ? (
            <button
              type="button"
              className="sc-link"
              disabled={switching}
              onClick={async () => {
                setPicked(alternative.sentence);
                try {
                  await onAsk(
                    `Switch to this strategy instead and re-plan the month around it: "${alternative.sentence}"`,
                    "Another strategy",
                  );
                } catch {
                  // The host shows the refusal.
                } finally {
                  setPicked(null);
                }
              }}
            >
              {picked === alternative.sentence ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : null}
              Use this one instead
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** What starts the funnel, what it sells, what follows. */
export function OfferLadder({
  ladder,
}: {
  ladder: NonNullable<Strategy["ladder"]>;
}) {
  const steps = [
    ["First step", ladder.entry],
    ["Main offer", ladder.core],
    ["Then", ladder.next],
  ] as const;
  return (
    <ol className="sc-ladder">
      {steps.map(([label, step]) =>
        step ? (
          <li key={label}>
            <span className="label">{label}</span>
            <b>{step.what}</b>
            {step.why ? <span className="note">{step.why}</span> : null}
          </li>
        ) : null,
      )}
    </ol>
  );
}

/**
 * The classic funnel step each stage is, and what people do there. Cuso
 * writes AIDA's four; the last three are stages of strategies saved before.
 */
const STAGES: Record<Stage["stage"], { label: string; people: string }> = {
  awareness: { label: "Awareness", people: "People find out about you" },
  interest: { label: "Interest", people: "They look at what you offer" },
  desire: { label: "Desire", people: "They want it" },
  action: { label: "Action", people: "They sign up, buy or book" },
  consideration: { label: "Consideration", people: "They weigh you up" },
  conversion: { label: "Conversion", people: "They buy or sign up" },
  loyalty: { label: "Loyalty", people: "They come back" },
};

/** The classic name of a stage: "Awareness". */
export function stageLabel(stage: Stage["stage"]): string {
  return STAGES[stage].label;
}

/**
 * The funnel: one drawing at fixed proportions, a slice per stage narrowing
 * to the sale, beside the steps in the same order. Each step says its goal
 * and about how much of the month serves it; every network carries every
 * step, so the networks stay in "Where it shows up".
 */
export function FunnelPlan({
  stages,
  calendar,
}: {
  stages: Stage[];
  calendar: Strategy["calendar"];
}) {
  const shares = stageShares(calendar);
  return (
    <div className="sc-funnel-wrap">
      <FunnelShape stages={stages} />
      <ol className="sc-funnel">
        {stages.map((stage, index) => {
          const { label, people } = STAGES[stage.stage];
          const share = shares?.get(stage.stage);
          return (
            <li key={stage.stage} className="sc-stage" tabIndex={0}>
              <div className="sc-stage-head">
                <span
                  className={`sc-stage-number num ${sliceFill(index, stages.length)}`}
                >
                  {index + 1}
                </span>
                <h3 className="sc-stage-name">{label}</h3>
                <span className="sc-stage-people">{people}</span>
              </div>
              <p className="sc-goal">{stage.goal}</p>
              {share !== undefined ? (
                <p className="sc-share">
                  About <b className="num">{share}%</b> of this month's posts
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** How wide the funnel still is, in percent, where its last stage ends. */
const FUNNEL_END = 36;
/** One slice's height in the drawing, where the funnel is 100 wide. */
const SLICE_HEIGHT = 24;
/** A stage's fill, top to bottom; the last one, the sale, is always green. */
const SLICE_FILLS = ["paper", "iris", "yellow"] as const;

function sliceFill(index: number, of: number): string {
  return index === of - 1 ? "green" : (SLICE_FILLS[index] ?? "yellow");
}

/**
 * The funnel drawn once in its own proportions (the viewBox keeps them), so
 * it never stretches with the text beside it: each slice as wide at its top
 * as the one above ends, narrower at its bottom.
 */
function FunnelShape({ stages }: { stages: Stage[] }) {
  const of = Math.max(stages.length, 1);
  const height = of * SLICE_HEIGHT;
  const edge = (at: number) => ((100 - FUNNEL_END) / 2) * (at / of);
  return (
    <div
      className="sc-funnel-shape"
      style={{ aspectRatio: `100 / ${height}` }}
      aria-hidden="true"
    >
      <svg viewBox={`0 0 100 ${height}`}>
        {stages.map((stage, index) => {
          const [top, bottom] = [edge(index), edge(index + 1)];
          const [y0, y1] = [index * SLICE_HEIGHT, (index + 1) * SLICE_HEIGHT];
          return (
            <polygon
              key={stage.stage}
              className={`sc-segment ${sliceFill(index, stages.length)}`}
              points={`${top},${y0} ${100 - top},${y0} ${100 - bottom},${y1} ${bottom},${y1}`}
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
      </svg>
      {stages.map((stage, index) => (
        <span
          key={stage.stage}
          className={`sc-slice-label ${sliceFill(index, stages.length)}`}
          style={{ top: `${((index + 0.5) / of) * 100}%` }}
        >
          {STAGES[stage.stage].label}
        </span>
      ))}
    </div>
  );
}

/** Each channel today, and what this plan makes it. */
export function BeforeAfter({
  rows,
}: {
  rows: NonNullable<Strategy["beforeAfter"]>;
}) {
  return (
    <ul className="sc-ba">
      <li className="sc-ba-head" aria-hidden="true">
        <span />
        <span className="label">Today</span>
        <span />
        <span className="label">With {AGENT_NAME}</span>
      </li>
      {rows.map((row) => (
        <li key={row.channel}>
          <span className="sc-ba-channel">
            <ChannelIcon
              channel={channelKey(row.channel) ?? row.channel}
              size={16}
            />
            {channelLabel(row.channel)}
          </span>
          <span className="sc-ba-before">{row.before}</span>
          <ArrowRight size={14} aria-hidden="true" className="sc-ba-arrow" />
          <span className="sc-ba-after">{row.after}</span>
        </li>
      ))}
    </ul>
  );
}

export function money(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en", {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return `${currency} ${amount}`;
  }
}

/**
 * Ads cost the owner money on top of their plan, so they are a Yes or No of
 * their own. Until the owner answers, neither is picked and Cuso's
 * suggestion is said in words; the budget only shows after a Yes. Saving a
 * budget asks him to plan the ads, and No takes them out again.
 */
export function AdsChoice({
  ads,
  onSetAds,
  approved = false,
}: {
  ads: NonNullable<Strategy["ads"]>;
  onSetAds?: (monthly: number) => Promise<void>;
  /** The plan is approved: a new budget writes a version to approve. */
  approved?: boolean;
}) {
  const monthly = managedBudget(ads);
  // A suggestion in another currency was never a US dollar amount.
  const suggested =
    ads.currency.toUpperCase() === "USD" ? ads.suggest : undefined;
  const on = monthly > 0;
  const [wants, setWants] = useState<boolean | null>(
    on ? true : ads.setByOwner ? false : null,
  );
  const [amount, setAmount] = useState(
    String(on ? monthly : (suggested?.monthly ?? "")),
  );
  const [saving, setSaving] = useState(false);
  const value = Number(amount.replace(/[^\d.]/g, ""));
  const questionId = useId();

  async function save(next: number) {
    if (!onSetAds) return;
    setSaving(true);
    try {
      await onSetAds(next);
    } catch {
      // The host shows the refusal; the choice stays to try again.
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="sc-budget">
      <p id={questionId} className="sc-budget-question">
        Do you want ads?
      </p>
      {suggested &&
      (META_ADS_OFFERED || suggested.channel !== "meta_ads") &&
      !on &&
      wants !== false ? (
        <p>
          {AGENT_NAME} suggests {money(suggested.monthly, "USD")} a month on{" "}
          {channelLabel(suggested.channel)}. {ads.expect}
        </p>
      ) : on ? (
        <p>
          {money(monthly, "USD")} a month. {ads.expect}
        </p>
      ) : null}
      <p className="note">
        Ads cost extra. You can add a marketing budget for Google Ads in CMO.
        {META_ADS_OFFERED ? " You pay Meta directly." : ""}
      </p>
      {/* Ad blockers hide anything labelled "Ads" (Brave hid these buttons, 2026-11-24). */}
      <div className="ob-tabs" role="group" aria-labelledby={questionId}>
        <button
          type="button"
          aria-pressed={wants === true}
          disabled={!onSetAds || saving}
          onClick={() => setWants(true)}
        >
          Yes
        </button>
        <button
          type="button"
          aria-pressed={wants === false}
          disabled={!onSetAds || saving}
          onClick={() => {
            setWants(false);
            if (on || !ads.setByOwner) void save(0);
          }}
        >
          No
        </button>
      </div>
      {wants && approved ? (
        <p className="note">
          {AGENT_NAME} adds ads to a new strategy for your approval. You choose
          when to launch each ad.
        </p>
      ) : null}
      {wants ? (
        <form
          className="sc-budget-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!Number.isFinite(value) || value <= 0) return;
            void save(value);
          }}
        >
          <label className="sc-budget-input">
            <span>USD</span>
            <input
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              aria-label="Monthly ad budget in USD"
              disabled={!onSetAds}
            />
            <span className="note">a month</span>
          </label>
          <button
            type="submit"
            className="button button-secondary button-small"
            disabled={!onSetAds || saving || (on && value === ads.monthly)}
          >
            {saving ? "Saving…" : on ? "Change budget" : "Start ads"}
          </button>
        </form>
      ) : wants === false ? (
        <p className="note">No ads. {ads.without}</p>
      ) : null}
    </div>
  );
}

const AREAS: Record<
  NonNullable<Strategy["improvements"]>[number]["area"],
  string
> = {
  landing: "Landing page",
  pricing: "Pricing",
  checkout: "Checkout",
  site: "Website",
  seo: "Search",
  product: "Product",
};

/** What only the owner can change, because it lives on their side. */
export function Improvements({
  items,
}: {
  items: NonNullable<Strategy["improvements"]>;
}) {
  return (
    <ul className="sc-improve">
      {items.map((item) => (
        <li key={item.idea}>
          <p className="sc-improve-area">
            {AREAS[item.area]}
            {item.url ? (
              <>
                {" · "}
                <a href={item.url} target="_blank" rel="noreferrer">
                  {item.url
                    .replace(/^https?:\/\/(www\.)?/, "")
                    .replace(/\/$/, "")}
                </a>
              </>
            ) : null}
          </p>
          <b>{item.idea}</b>
          <dl className="sc-improve-facts">
            {item.now ? (
              <>
                <dt>Today</dt>
                <dd>{item.now}</dd>
              </>
            ) : null}
            <dt>Why</dt>
            <dd>{item.why}</dd>
          </dl>
        </li>
      ))}
    </ul>
  );
}

/**
 * Where Cuso reads the funnel's real numbers. Each source is optional; what
 * none of them covers, Cuso estimates and asks the owner for.
 */
export function MeasureFunnel({
  sources,
  onConnect,
  measureError = null,
  connectedLinks = {},
}: {
  sources: (Omit<Source, "status"> & {
    status: Source["status"] | "reconnect";
  })[];
  /** What a connected source leads to, beside its "Connected". */
  connectedLinks?: Partial<Record<Source["provider"], React.ReactNode>>;
  onConnect: (
    provider: Source["provider"],
  ) => Promise<{ url: string | null; error: string | null }>;
  measureError?: string | null;
}) {
  const [pending, setPending] = useState<Source["provider"] | null>(null);
  const [error, setError] = useState<string | null>(measureError);
  const [, startTransition] = useTransition();

  function connect(provider: Source["provider"]) {
    setPending(provider);
    setError(null);
    startTransition(async () => {
      try {
        const result = await onConnect(provider);
        if (result.url) {
          window.location.assign(result.url);
          return;
        }
        setError(result.error);
      } catch {
        setError("Could not connect. Try again.");
      }
      setPending(null);
    });
  }

  return (
    <div className="sc-sources">
      <ul>
        {sources.map((source) => {
          const Icon = SOURCE_ICONS[source.provider];
          const label =
            source.status === "pending"
              ? "Finish connecting"
              : source.status === "reconnect"
                ? "Reconnect"
                : "Connect";
          return (
            <li key={source.provider}>
              <span className="sc-source-icon">
                <Icon size={18} aria-hidden="true" />
              </span>
              <span className="sc-source-text">
                <b>{source.name}</b>
                <span className="note">{source.measures}</span>
              </span>
              {source.status === "connected" ? (
                <span className="sc-source-status">
                  <StatusText>Connected</StatusText>
                  {connectedLinks[source.provider]}
                </span>
              ) : source.readOnly ? (
                <span className="note">Managed by the original Cuso</span>
              ) : (
                <button
                  type="button"
                  className="button button-secondary button-small"
                  aria-label={`${label} ${source.name}`}
                  disabled={pending !== null}
                  onClick={() => connect(source.provider)}
                >
                  {pending === source.provider ? (
                    <Loader2 size={14} className="spin" aria-hidden="true" />
                  ) : null}
                  {label}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {error ? (
        <p className="sc-source-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
