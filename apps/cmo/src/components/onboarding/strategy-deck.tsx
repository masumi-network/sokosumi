"use client";

import "./strategy-deck.css";

import type { CmoOverview } from "@sokosumi/core-client";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { type KeyboardEvent, useMemo, useState } from "react";
import { channelLabel } from "../../lib/calendar";
import { channelKey, formatName } from "../../lib/channels";
import { ChannelIcon } from "../channel-icon";
import { Alternatives, OfferLadder, stageLabel } from "../strategy-core";
import { outcomeLine } from "../strategy-reveal";

type Strategy = NonNullable<CmoOverview["strategy"]>;
type Entry = Strategy["calendar"][number];
type ChannelEntry = Strategy["channels"][number];
type GtmModel = NonNullable<NonNullable<CmoOverview["brandBrain"]>["gtmModel"]>;

const GTM_LABELS: Record<GtmModel, string> = {
  b2b_sales: "B2B sales-led",
  plg_saas: "Self-serve software",
  devtool: "Developer tool",
  d2c_ecom: "Direct-to-consumer",
  local_service: "Local service",
  creator_media: "Creator & media",
};

type ChannelTierId = "primary" | "supporting" | "syndicated";

interface ChannelTierGroup {
  id: ChannelTierId;
  label: string;
  channels: ChannelEntry[];
}

function classifyChannelRole(
  channel: ChannelEntry,
  index: number,
  hasExplicitRoles: boolean,
): ChannelTierId {
  if (channel.role === "primary" || channel.role === "main") return "primary";
  if (channel.role === "syndicated") return "syndicated";
  if (channel.role === "supporting" || channel.role === "side") {
    return "supporting";
  }
  if (!hasExplicitRoles) {
    return index < 2 ? "primary" : "supporting";
  }
  return "supporting";
}

function groupChannelsByTier(channels: ChannelEntry[]): ChannelTierGroup[] {
  const hasExplicitRoles = channels.some((channel) => Boolean(channel.role));
  const buckets: Record<ChannelTierId, ChannelEntry[]> = {
    primary: [],
    supporting: [],
    syndicated: [],
  };
  channels.forEach((channel, index) => {
    const tier = classifyChannelRole(channel, index, hasExplicitRoles);
    buckets[tier].push(channel);
  });
  const ordered: { id: ChannelTierId; label: string }[] = [
    { id: "primary", label: "Primary focus" },
    { id: "supporting", label: "Supporting" },
    { id: "syndicated", label: "Cross-posted" },
  ];
  return ordered
    .filter((tier) => buckets[tier.id].length > 0)
    .map((tier) => ({
      id: tier.id,
      label: tier.label,
      channels: buckets[tier.id],
    }));
}

/** Pick up to 3 varied example entries across different channels. */
function pickExampleEntries(entries: readonly Entry[]): Entry[] {
  const live = entries.filter((entry) => entry.status !== "skipped");
  const picked: Entry[] = [];
  const seen = new Set<string>();
  for (const entry of live) {
    const key = entry.channel.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      picked.push(entry);
      if (picked.length === 3) return picked;
    }
  }
  for (const entry of live) {
    if (!picked.includes(entry)) {
      picked.push(entry);
      if (picked.length === 3) return picked;
    }
  }
  return picked;
}

function slideIndexAfterKey(
  event: Pick<KeyboardEvent<HTMLButtonElement>, "key">,
  index: number,
  count: number,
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

type SlideId = "thesis" | "audience" | "channels" | "journey" | "proof";

interface SlideSpec {
  id: SlideId;
  label: string;
}

export interface StrategyDeckProps {
  overview: CmoOverview;
  strategy: Strategy;
  goal: string;
  onAsk?: (text: string, label?: string) => Promise<void>;
  onOpenEntry?: (entry: Entry) => void;
  onOpenFull?: () => void;
}

/**
 * Minimal, slide-by-slide CMO pitch deck built from the live strategy data.
 * Sits alongside the existing full breakdown so founders can scan the big
 * strategic picture cleanly without scroll fatigue.
 */
export function StrategyDeck({
  overview,
  strategy,
  goal,
  onAsk,
  onOpenEntry,
  onOpenFull,
}: StrategyDeckProps) {
  const [activeId, setActiveId] = useState<SlideId>("thesis");
  const [comparing, setComparing] = useState(false);

  const who =
    strategy.idea?.who ?? strategy.audience ?? strategy.focus?.segment ?? null;
  const offer = strategy.idea?.offer ?? strategy.ladder?.core.what ?? null;
  const bottleneck = strategy.barrier?.text ?? strategy.focus?.problem ?? null;
  const edge =
    strategy.idea?.position ??
    strategy.positioning ??
    strategy.idea?.attract ??
    null;
  const pillars = strategy.pillars ?? [];
  const objections = strategy.focus?.objections ?? [];
  const stages = strategy.funnel ?? [];
  const alternatives = strategy.alternatives ?? [];
  const channelTiers = useMemo(
    () => groupChannelsByTier(strategy.channels ?? []),
    [strategy.channels],
  );
  const examples = useMemo(
    () => pickExampleEntries(strategy.calendar ?? []),
    [strategy.calendar],
  );
  const measures = useMemo(() => {
    const out: string[] = [];
    if (strategy.objective?.metric) out.push(strategy.objective.metric);
    for (const stage of stages) {
      const label =
        stage.measure?.value?.trim() || stage.measure?.source?.trim();
      if (label && !out.includes(label)) {
        out.push(label);
      }
    }
    return out.slice(0, 4);
  }, [strategy.objective?.metric, stages]);

  const slides = useMemo<SlideSpec[]>(() => {
    const list: SlideSpec[] = [{ id: "thesis", label: "Thesis" }];
    if (who || offer || pillars.length > 0 || objections.length > 0) {
      list.push({ id: "audience", label: "Who & offer" });
    }
    if (channelTiers.length > 0) {
      list.push({ id: "channels", label: "Channels" });
    }
    if (stages.length > 0 || strategy.ladder) {
      list.push({ id: "journey", label: "How it works" });
    }
    if (examples.length > 0 || measures.length > 0) {
      list.push({ id: "proof", label: "Examples & tracking" });
    }
    return list;
  }, [
    who,
    offer,
    pillars.length,
    objections.length,
    channelTiers.length,
    stages.length,
    strategy.ladder,
    examples.length,
    measures.length,
  ]);

  const activeIndex = Math.max(
    0,
    slides.findIndex((slide) => slide.id === activeId),
  );
  const activeSlide = slides[activeIndex] ?? slides[0]!;
  const prevSlide = activeIndex > 0 ? slides[activeIndex - 1] : null;
  const nextSlide =
    activeIndex < slides.length - 1 ? slides[activeIndex + 1] : null;

  const gtmModel = overview.brandBrain?.gtmModel;
  const gtmLabel = gtmModel ? GTM_LABELS[gtmModel] : null;
  const displayGoal =
    (strategy.idea?.sentence && strategy.idea.sentence !== goal
      ? strategy.idea.sentence
      : null) ||
    (strategy.summary && strategy.summary !== goal ? strategy.summary : null) ||
    goal ||
    outcomeLine(strategy) ||
    strategy.summary;
  const thesisText =
    strategy.why && strategy.why !== displayGoal && strategy.why !== goal
      ? strategy.why
      : strategy.summary &&
          strategy.summary !== displayGoal &&
          strategy.summary !== goal
        ? strategy.summary
        : null;

  return (
    <section className="ob-deck" aria-label="Strategy deck">
      <div className="ob-deck-rail">
        <span className="ob-deck-rail-label">Strategy deck</span>
        <nav className="ob-deck-tabs" aria-label="Strategy slides">
          {slides.map((slide, index) => {
            const selected = slide.id === activeSlide.id;
            const num = String(index + 1).padStart(2, "0");
            return (
              <button
                key={slide.id}
                id={`ob-deck-slide-${slide.id}`}
                type="button"
                aria-current={selected ? "step" : undefined}
                className="ob-deck-tab"
                onClick={() => setActiveId(slide.id)}
                onKeyDown={(event) => {
                  const target = slideIndexAfterKey(
                    event,
                    index,
                    slides.length,
                  );
                  if (target === null) return;
                  event.preventDefault();
                  const next = slides[target]!;
                  setActiveId(next.id);
                  document.getElementById(`ob-deck-slide-${next.id}`)?.focus();
                }}
              >
                <span className="ob-deck-num" aria-hidden="true">
                  {num}
                </span>
                <span className="ob-deck-tab-label">{slide.label}</span>
              </button>
            );
          })}
        </nav>
        <p className="ob-deck-rail-foot ob-small muted">
          Slide {activeIndex + 1} of {slides.length}
        </p>
      </div>

      <div id={`ob-deck-panel-${activeSlide.id}`} className="ob-deck-stage">
        <div className="ob-deck-head">
          <span className="ob-deck-kicker">
            {String(activeIndex + 1).padStart(2, "0")} · {activeSlide.label}
          </span>
          {activeSlide.id === "thesis" && gtmLabel ? (
            <span className="ob-deck-tag">{gtmLabel}</span>
          ) : null}
        </div>

        {activeSlide.id === "thesis" ? (
          <div className="ob-deck-content">
            <h2 className="ob-h1 ob-deck-title">{displayGoal}</h2>
            {thesisText ? <p className="ob-deck-lead">{thesisText}</p> : null}

            {bottleneck || edge ? (
              <div className="ob-deck-grid-2">
                {bottleneck ? (
                  <div className="ob-deck-box">
                    <span className="ob-deck-box-label">What stops buyers</span>
                    <p>{bottleneck}</p>
                  </div>
                ) : null}
                {edge ? (
                  <div className="ob-deck-box ob-deck-box-strong">
                    <span className="ob-deck-box-label">Our angle</span>
                    <p>{edge}</p>
                  </div>
                ) : null}
              </div>
            ) : null}

            {alternatives.length > 0 ? (
              <div className="ob-deck-alts">
                <div className="ob-deck-alts-bar">
                  <span className="ob-small muted">
                    Weighed {alternatives.length} other{" "}
                    {alternatives.length === 1 ? "angle" : "angles"}
                  </span>
                  <button
                    type="button"
                    className="sc-link"
                    aria-expanded={comparing}
                    onClick={() => setComparing(!comparing)}
                  >
                    {comparing ? "Hide them" : "Compare them"}
                  </button>
                </div>
                {comparing ? (
                  <Alternatives alternatives={alternatives} onAsk={onAsk} />
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {activeSlide.id === "audience" ? (
          <div className="ob-deck-content">
            <h2 className="ob-h1 ob-deck-title">
              Who we speak to and what we offer
            </h2>
            {who || offer ? (
              <div className="ob-deck-grid-2">
                {who ? (
                  <div className="ob-deck-box">
                    <span className="ob-deck-box-label">Target buyer</span>
                    <p>{who}</p>
                  </div>
                ) : null}
                {offer ? (
                  <div className="ob-deck-box ob-deck-box-strong">
                    <span className="ob-deck-box-label">Main offer</span>
                    <p>{offer}</p>
                  </div>
                ) : null}
              </div>
            ) : null}
            {pillars.length > 0 ? (
              <div className="ob-deck-block">
                <span className="ob-deck-box-label">Core topics</span>
                <ul className="ob-deck-pillars">
                  {pillars.map((pillar) => (
                    <li key={pillar.name} className="ob-deck-pillar">
                      <strong>{pillar.name}</strong>
                      {pillar.why ? (
                        <span className="ob-small muted">{pillar.why}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {objections.length > 0 ? (
              <div className="ob-deck-block">
                <span className="ob-deck-box-label">
                  Buyer questions we answer
                </span>
                <ul className="ob-deck-list">
                  {objections.slice(0, 3).map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}

        {activeSlide.id === "channels" ? (
          <div className="ob-deck-content">
            <h2 className="ob-h1 ob-deck-title">Where effort goes first</h2>
            <div className="ob-deck-tiers">
              {channelTiers.map((tier) => (
                <div
                  key={tier.id}
                  className={
                    tier.id === "primary"
                      ? "ob-deck-tier ob-deck-tier-primary"
                      : "ob-deck-tier"
                  }
                >
                  <div className="ob-deck-tier-head">
                    <span
                      className={
                        tier.id === "primary"
                          ? "ob-deck-tier-badge ob-deck-tier-badge-primary"
                          : "ob-deck-tier-badge"
                      }
                    >
                      {tier.label}
                    </span>
                    <div className="ob-deck-tier-nets">
                      {tier.channels.map((channel) => {
                        const key = channelKey(channel.channel);
                        return (
                          <span
                            key={channel.channel}
                            className="ob-deck-net-chip"
                          >
                            {key ? (
                              <ChannelIcon channel={key} size={14} />
                            ) : null}
                            {channelLabel(channel.channel)}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                  <ul className="ob-deck-tier-reasons">
                    {tier.channels
                      .filter((channel) => channel.why || channel.buyer)
                      .slice(0, 3)
                      .map((channel) => (
                        <li key={channel.channel}>
                          <strong>{channelLabel(channel.channel)}:</strong>{" "}
                          {channel.why ?? channel.buyer}
                        </li>
                      ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {activeSlide.id === "journey" ? (
          <div className="ob-deck-content">
            <h2 className="ob-h1 ob-deck-title">
              How strangers become customers
            </h2>
            {stages.length > 0 ? (
              <ol className="ob-deck-stages">
                {stages.map((stage, index) => (
                  <li key={stage.stage} className="ob-deck-stage-card">
                    <span className="ob-deck-box-label">
                      {String(index + 1).padStart(2, "0")} ·{" "}
                      {stageLabel(stage.stage)}
                    </span>
                    <p>{stage.goal}</p>
                  </li>
                ))}
              </ol>
            ) : null}
            {strategy.ladder ? (
              <div className="ob-deck-block">
                <span className="ob-deck-box-label">Offer path</span>
                <OfferLadder ladder={strategy.ladder} />
              </div>
            ) : null}
          </div>
        ) : null}

        {activeSlide.id === "proof" ? (
          <div className="ob-deck-content">
            <h2 className="ob-h1 ob-deck-title">
              Examples and how we track results
            </h2>
            {examples.length > 0 ? (
              <div className="ob-deck-block">
                <span className="ob-deck-box-label">Example posts</span>
                <div className="ob-deck-examples">
                  {examples.map((entry) => {
                    const key = channelKey(entry.channel);
                    const label = `${channelLabel(entry.channel)} · ${formatName(entry.channel, entry.format)}`;
                    return onOpenEntry ? (
                      <button
                        key={entry.id}
                        type="button"
                        className="ob-deck-example ob-deck-example-btn"
                        onClick={() => onOpenEntry(entry)}
                      >
                        <span className="ob-deck-example-meta">
                          {key ? <ChannelIcon channel={key} size={14} /> : null}
                          {label}
                        </span>
                        <span className="ob-deck-example-title">
                          {entry.title}
                        </span>
                      </button>
                    ) : (
                      <div key={entry.id} className="ob-deck-example">
                        <span className="ob-deck-example-meta">
                          {key ? <ChannelIcon channel={key} size={14} /> : null}
                          {label}
                        </span>
                        <span className="ob-deck-example-title">
                          {entry.title}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
            {measures.length > 0 ? (
              <div className="ob-deck-block">
                <span className="ob-deck-box-label">What we measure</span>
                <ul className="ob-deck-list">
                  {measures.map((measure) => (
                    <li key={measure}>{measure}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="ob-deck-foot">
          <button
            type="button"
            className="button button-ghost button-small"
            disabled={!prevSlide}
            onClick={() => {
              if (prevSlide) setActiveId(prevSlide.id);
            }}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            Previous
          </button>

          <div className="ob-deck-foot-right">
            {nextSlide ? (
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => setActiveId(nextSlide.id)}
              >
                Next: {nextSlide.label}
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            ) : onOpenFull ? (
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={onOpenFull}
              >
                Open full breakdown
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
