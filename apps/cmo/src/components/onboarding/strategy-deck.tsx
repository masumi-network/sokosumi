"use client";

import "./strategy-deck.css";
import "./strategy-deck-slides.css";

import type { CmoOverview } from "@sokosumi/core-client";
import { stripCmoInternalIds } from "@sokosumi/utils";
import { ArrowLeft, ArrowRight, Users } from "lucide-react";
import { type KeyboardEvent, useMemo, useState } from "react";
import { channelLabel } from "../../lib/calendar";
import { channelKey, formatName } from "../../lib/channels";
import {
  describeStageMeasure,
  isUnmeasuredText,
  stageShares,
  strategyApproved,
} from "../../lib/strategy";
import { ChannelIcon } from "../channel-icon";
import { Alternatives, stageLabel } from "../strategy-core";
import { outcomeLine } from "../strategy-reveal";

type Strategy = NonNullable<CmoOverview["strategy"]>;
type Entry = Strategy["calendar"][number];
type ChannelEntry = Strategy["channels"][number];
type Stage = NonNullable<Strategy["funnel"]>[number];
type GtmModel = NonNullable<NonNullable<CmoOverview["brandBrain"]>["gtmModel"]>;

const GTM_LABELS: Record<GtmModel, string> = {
  b2b_sales: "B2B sales-led",
  plg_saas: "Self-serve software",
  devtool: "Developer tool",
  d2c_ecom: "Direct-to-consumer",
  local_service: "Local service",
  creator_media: "Creator & media",
};

const BARRIER_LABELS: Record<string, string> = {
  trust: "Trust barrier",
  awareness: "Awareness gap",
  price: "Price sensitivity",
  switching: "Switching friction",
  timing: "Urgency & timing",
  complexity: "Perceived complexity",
};

const PILLAR_FILLS = ["iris", "yellow", "green", "ink"] as const;
const FUNNEL_END = 36;
const FUNNEL_SLICE_HEIGHT = 26;
const FUNNEL_FILLS = ["paper", "iris", "yellow"] as const;

function funnelSliceFill(index: number, total: number): string {
  return index === total - 1 ? "green" : (FUNNEL_FILLS[index] ?? "yellow");
}

function formatBarrierLabel(kind: string | undefined): string | null {
  if (!kind) return null;
  return (
    BARRIER_LABELS[kind.toLowerCase()] ??
    `${kind.slice(0, 1).toUpperCase()}${kind.slice(1).replace(/_/g, " ")}`
  );
}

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

type SlideId =
  | "thesis"
  | "customer"
  | "offer"
  | "funnel"
  | "channels"
  | "proof";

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
 * Interactive CMO strategy deck built from live strategy and Brand Brain data.
 * Gives founders an executive walk-through (Thesis, Target customer, The offer,
 * The funnel, Channels, Examples & tracking) matching CMO's hairline system.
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

  const brain = overview.brandBrain;
  const icpSegment =
    strategy.focus?.segment ??
    strategy.idea?.who ??
    strategy.audience ??
    brain?.profile?.customers?.headline ??
    null;
  const icpContext =
    brain?.profile?.customers?.answer ??
    brain?.profile?.buyers?.answer ??
    (strategy.audience && strategy.audience !== icpSegment
      ? strategy.audience
      : null);
  const icpProblem =
    strategy.focus?.problem ??
    brain?.profile?.problems?.answer ??
    brain?.profile?.problems?.headline ??
    null;
  const barrierText = strategy.barrier?.text ?? null;
  const barrierTag = formatBarrierLabel(strategy.barrier?.kind);
  const bottleneck = barrierText ?? icpProblem;
  const edge =
    strategy.idea?.position ??
    strategy.positioning ??
    brain?.profile?.positioning?.headline ??
    strategy.idea?.attract ??
    null;

  const mainOffer =
    strategy.offer?.what ??
    strategy.idea?.offer ??
    strategy.ladder?.core.what ??
    null;
  const offerWhy = strategy.offer?.why ?? strategy.ladder?.core.why ?? null;
  const offerAction = strategy.offer?.action ?? null;

  const pillars = strategy.pillars ?? [];
  const mix = strategy.mix ?? [];
  const objections = useMemo(() => {
    const direct = strategy.focus?.objections ?? [];
    if (direct.length > 0) return direct.slice(0, 3);
    const voc = (brain?.voiceOfCustomer ?? [])
      .filter((item) => item.kind === "objection" || item.kind === "pain")
      .map((item) => item.quote);
    return voc.slice(0, 3);
  }, [strategy.focus?.objections, brain?.voiceOfCustomer]);

  const stages = strategy.funnel ?? [];
  const shares = useMemo(
    () => stageShares(strategy.calendar ?? []),
    [strategy.calendar],
  );
  const alternatives = strategy.alternatives ?? [];
  const improvements = strategy.improvements ?? [];
  const leftOut = strategy.leftOut ?? [];
  const beforeAfterMap = useMemo(() => {
    const map = new Map<string, { before: string; after: string }>();
    for (const item of strategy.beforeAfter ?? []) {
      map.set(item.channel.toLowerCase(), {
        before: item.before,
        after: item.after,
      });
    }
    return map;
  }, [strategy.beforeAfter]);

  const channelTiers = useMemo(
    () => groupChannelsByTier(strategy.channels ?? []),
    [strategy.channels],
  );
  const icpChannels = useMemo(() => {
    const keys: string[] = [];
    for (const ch of strategy.channels ?? []) {
      const key = channelKey(ch.channel);
      if (key && !keys.includes(key)) keys.push(key);
    }
    return keys.slice(0, 5);
  }, [strategy.channels]);

  const ladderSteps = useMemo(() => {
    const steps: {
      step: string;
      label: string;
      what: string;
      why?: string;
      core?: boolean;
    }[] = [];
    if (strategy.ladder?.entry) {
      steps.push({
        step: "01",
        label: "First step",
        what: strategy.ladder.entry.what,
        why: strategy.ladder.entry.why,
      });
    } else if (strategy.idea?.attract && strategy.ladder?.core) {
      steps.push({
        step: "01",
        label: "First touch",
        what: strategy.idea.attract,
        why: "Earns attention before asking for a commitment.",
      });
    }
    if (strategy.ladder?.core) {
      steps.push({
        step: String(steps.length + 1).padStart(2, "0"),
        label: "Main offer",
        what: strategy.ladder.core.what,
        why: strategy.ladder.core.why,
        core: true,
      });
    }
    if (strategy.ladder?.next) {
      steps.push({
        step: String(steps.length + 1).padStart(2, "0"),
        label: "Then",
        what: strategy.ladder.next.what,
        why: strategy.ladder.next.why,
      });
    }
    return steps;
  }, [strategy.ladder, strategy.idea?.attract]);

  const examples = useMemo(
    () => pickExampleEntries(strategy.calendar ?? []),
    [strategy.calendar],
  );
  const approved = strategyApproved(overview);
  const hasShopify = overview.measurement.some(
    (item) => item.provider === "shopify",
  );
  const measures = useMemo(() => {
    const out: { label: string; value: string; needsConnection: boolean }[] =
      [];
    if (strategy.objective?.metric) {
      const targetValue =
        strategy.objective.target ?? strategy.objective.outcome;
      if (targetValue && !isUnmeasuredText(targetValue)) {
        out.push({
          label: strategy.objective.metric,
          value: targetValue,
          needsConnection: false,
        });
      }
    }
    for (const stage of stages) {
      const label = stage.metric?.trim() || stageLabel(stage.stage);
      const described = describeStageMeasure(stage, {
        hasShopify,
        sourceOfTruth: strategy.measurement?.sourceOfTruth,
        approved,
      });
      if (described.value && !out.some((item) => item.label === label)) {
        out.push({
          label,
          value: described.value,
          needsConnection: described.needsConnection,
        });
      }
    }
    return out.slice(0, 4);
  }, [
    strategy.objective,
    strategy.measurement?.sourceOfTruth,
    stages,
    hasShopify,
    approved,
  ]);
  const hasUnmeasured = measures.some((measure) => measure.needsConnection);
  const cleanObjectiveBaseline =
    strategy.objective?.baseline &&
    !isUnmeasuredText(strategy.objective.baseline)
      ? strategy.objective.baseline
      : null;

  const slides = useMemo<SlideSpec[]>(() => {
    const list: SlideSpec[] = [{ id: "thesis", label: "Thesis" }];
    if (
      icpSegment ||
      icpProblem ||
      pillars.length > 0 ||
      objections.length > 0
    ) {
      list.push({ id: "customer", label: "Target customer" });
    }
    if (mainOffer || ladderSteps.length > 0 || improvements.length > 0) {
      list.push({ id: "offer", label: "The offer" });
    }
    if (stages.length > 0) {
      list.push({ id: "funnel", label: "The funnel" });
    }
    if (channelTiers.length > 0) {
      list.push({ id: "channels", label: "Channels" });
    }
    if (examples.length > 0 || measures.length > 0) {
      list.push({ id: "proof", label: "Examples & tracking" });
    }
    return list;
  }, [
    icpSegment,
    icpProblem,
    pillars.length,
    objections.length,
    mainOffer,
    ladderSteps.length,
    improvements.length,
    stages.length,
    channelTiers.length,
    examples.length,
    measures.length,
  ]);

  const activeIndex = Math.max(
    0,
    slides.findIndex((slide) => slide.id === activeId),
  );
  const activeSlide = slides[activeIndex] ?? slides[0]!;
  // Every slide is laid out in the same cell and only the picked one shows, so
  // the card is as tall as its longest slide and never changes size.
  const shows = (id: SlideId) => slides.some((slide) => slide.id === id);
  const slideProps = (id: SlideId) => {
    const hidden = id !== activeSlide.id;
    return {
      className: "ob-deck-content",
      "aria-hidden": hidden || undefined,
      inert: hidden,
    };
  };
  const prevSlide = activeIndex > 0 ? slides[activeIndex - 1] : null;
  const nextSlide =
    activeIndex < slides.length - 1 ? slides[activeIndex + 1] : null;

  const gtmModel = brain?.gtmModel;
  const gtmLabel = gtmModel ? GTM_LABELS[gtmModel] : null;
  const thesisSentence =
    (strategy.idea?.sentence && strategy.idea.sentence !== goal
      ? strategy.idea.sentence
      : null) ||
    (strategy.summary && strategy.summary !== goal ? strategy.summary : null) ||
    goal ||
    outcomeLine(strategy) ||
    strategy.summary;
  const thesisSub =
    strategy.why && strategy.why !== thesisSentence && strategy.why !== goal
      ? strategy.why
      : strategy.summary &&
          strategy.summary !== thesisSentence &&
          strategy.summary !== goal
        ? strategy.summary
        : null;

  const totalPillarShare = pillars.reduce((sum, item) => sum + item.share, 0);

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

        <div className="ob-deck-slides">
          {shows("thesis") ? (
            <div {...slideProps("thesis")}>
              <h2 className="ob-h1 ob-deck-title">The strategy</h2>
              <div className="ob-deck-thesis">
                <p className="ob-deck-thesis-text">{thesisSentence}</p>
                {thesisSub ? <p className="ob-deck-lead">{thesisSub}</p> : null}
              </div>

              {strategy.objective?.metric &&
              (strategy.objective.target || cleanObjectiveBaseline) ? (
                <div className="ob-deck-outcome">
                  <span className="ob-deck-box-label">Target outcome</span>
                  <div className="ob-deck-outcome-row">
                    <strong>{strategy.objective.metric}</strong>
                    <span className="ob-deck-outcome-values">
                      {cleanObjectiveBaseline ? (
                        <>
                          <span className="ob-small muted">
                            {cleanObjectiveBaseline}
                          </span>
                          {strategy.objective.target ? (
                            <ArrowRight
                              size={14}
                              className="ob-deck-arrow"
                              aria-hidden="true"
                            />
                          ) : null}
                        </>
                      ) : null}
                      {strategy.objective.target ? (
                        <span className="ob-deck-pill-ok">
                          {strategy.objective.target}
                        </span>
                      ) : null}
                    </span>
                  </div>
                </div>
              ) : null}

              {bottleneck || edge ? (
                <div className="ob-deck-grid-2">
                  {bottleneck ? (
                    <div className="ob-deck-box">
                      <div className="ob-deck-box-head">
                        <span className="ob-deck-box-label">
                          What stops buyers
                        </span>
                        {barrierTag ? (
                          <span className="ob-deck-tag">{barrierTag}</span>
                        ) : null}
                      </div>
                      <p>{bottleneck}</p>
                    </div>
                  ) : null}
                  {edge ? (
                    <div className="ob-deck-box ob-deck-box-card">
                      <span className="ob-deck-box-label">Our angle</span>
                      <p className="ob-deck-emphasis">{edge}</p>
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

          {shows("customer") ? (
            <div {...slideProps("customer")}>
              <h2 className="ob-h1 ob-deck-title">Who we win first</h2>

              {icpSegment ? (
                <div className="ob-deck-icp">
                  <div className="ob-deck-icp-main">
                    <span className="ob-deck-icp-avatar" aria-hidden="true">
                      <Users size={18} />
                    </span>
                    <div className="ob-deck-icp-copy">
                      <span className="ob-deck-box-label">
                        Target customer profile
                      </span>
                      <p className="ob-deck-icp-name">{icpSegment}</p>
                      {icpContext ? (
                        <p className="ob-small muted">{icpContext}</p>
                      ) : null}
                    </div>
                  </div>
                  {icpChannels.length > 0 ? (
                    <div className="ob-deck-icp-where">
                      <span className="ob-deck-box-label">
                        Where we reach them
                      </span>
                      <div className="ob-deck-icp-nets">
                        {icpChannels.map((key) => (
                          <span key={key} className="ob-deck-net-chip">
                            <ChannelIcon channel={key} size={14} />
                            {channelLabel(key)}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {icpProblem || barrierText ? (
                <div className="ob-deck-grid-2">
                  {icpProblem ? (
                    <div className="ob-deck-box">
                      <span className="ob-deck-box-label">Core problem</span>
                      <p>{icpProblem}</p>
                    </div>
                  ) : null}
                  {barrierText ? (
                    <div className="ob-deck-box">
                      <div className="ob-deck-box-head">
                        <span className="ob-deck-box-label">
                          Buying barrier
                        </span>
                        {barrierTag ? (
                          <span className="ob-deck-tag">{barrierTag}</span>
                        ) : null}
                      </div>
                      <p>{barrierText}</p>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {pillars.length > 0 ? (
                <div className="ob-deck-block">
                  <div className="ob-deck-box-head">
                    <span className="ob-deck-box-label">
                      What they hear from us
                    </span>
                  </div>
                  {totalPillarShare > 0 ? (
                    <div className="ob-deck-mix-bar" aria-hidden="true">
                      {pillars.map((pillar, index) => (
                        <span
                          key={pillar.name}
                          className={`ob-deck-mix-seg fill-${PILLAR_FILLS[index % PILLAR_FILLS.length]}`}
                          style={{ flex: pillar.share }}
                        />
                      ))}
                    </div>
                  ) : null}
                  <ul className="ob-deck-pillars">
                    {pillars.map((pillar, index) => {
                      const cleanWhy = pillar.why
                        ? stripCmoInternalIds(pillar.why)
                        : "";
                      return (
                        <li key={pillar.name} className="ob-deck-pillar">
                          <div className="ob-deck-pillar-head">
                            <span
                              className={`ob-deck-mix-dot fill-${PILLAR_FILLS[index % PILLAR_FILLS.length]}`}
                              aria-hidden="true"
                            />
                            <strong>{pillar.name}</strong>
                            <span className="ob-small muted num">
                              {pillar.share}%
                            </span>
                          </div>
                          {cleanWhy ? (
                            <span className="ob-small muted">{cleanWhy}</span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                  {mix.length > 0 ? (
                    <p className="ob-small muted">
                      Content mix:{" "}
                      {mix
                        .map((item) => `${item.share}% ${item.approach}`)
                        .join(" · ")}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {objections.length > 0 ? (
                <div className="ob-deck-block">
                  <span className="ob-deck-box-label">
                    Buyer questions we answer
                  </span>
                  <ul className="ob-deck-list">
                    {objections.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}

          {shows("offer") ? (
            <div {...slideProps("offer")}>
              <h2 className="ob-h1 ob-deck-title">The offer</h2>

              {mainOffer ? (
                <div className="ob-deck-offer-hero">
                  <div className="ob-deck-box-head">
                    <span className="ob-deck-box-label">Main offer</span>
                    {offerAction ? (
                      <span className="ob-deck-pill-ok">{offerAction}</span>
                    ) : null}
                  </div>
                  <p className="ob-deck-offer-name">{mainOffer}</p>
                  {offerWhy ? <p className="ob-deck-lead">{offerWhy}</p> : null}
                  {edge ? (
                    <p className="ob-deck-offer-pos">
                      <span className="muted">Positioned as:</span>{" "}
                      <strong>{edge}</strong>
                    </p>
                  ) : null}
                </div>
              ) : null}

              {ladderSteps.length > 0 ? (
                <div className="ob-deck-block">
                  <span className="ob-deck-box-label">Offer path</span>
                  <ol className="ob-deck-ladder">
                    {ladderSteps.map((item) => (
                      <li
                        key={item.label}
                        className={
                          item.core
                            ? "ob-deck-ladder-step ob-deck-ladder-core"
                            : "ob-deck-ladder-step"
                        }
                      >
                        <span className="ob-deck-box-label">
                          {item.step} · {item.label}
                        </span>
                        <strong>{item.what}</strong>
                        {item.why ? (
                          <span className="ob-small muted">{item.why}</span>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                </div>
              ) : null}

              {improvements.length > 0 ? (
                <div className="ob-deck-block">
                  <span className="ob-deck-box-label">
                    Site fixes that help this offer convert
                  </span>
                  <ul className="ob-deck-fixes">
                    {improvements.slice(0, 3).map((item) => (
                      <li
                        key={`${item.area}-${item.idea}`}
                        className="ob-deck-fix"
                      >
                        <span className="ob-deck-tag">
                          {item.area.slice(0, 1).toUpperCase()}
                          {item.area.slice(1).replace(/_/g, " ")}
                        </span>
                        <div className="ob-deck-fix-copy">
                          <strong>{item.idea}</strong>
                          <span className="ob-small muted">{item.why}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}

          {shows("funnel") ? (
            <div {...slideProps("funnel")}>
              <h2 className="ob-h1 ob-deck-title">How buyers convert</h2>
              <DeckFunnel stages={stages} shares={shares} />
            </div>
          ) : null}

          {shows("channels") ? (
            <div {...slideProps("channels")}>
              <h2 className="ob-h1 ob-deck-title">Where effort goes</h2>
              <div className="ob-deck-tiers">
                {channelTiers.map((tier) => (
                  <div key={tier.id} className="ob-deck-tier">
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
                      <span className="ob-small muted num">
                        {tier.channels.length}{" "}
                        {tier.channels.length === 1 ? "channel" : "channels"}
                      </span>
                    </div>
                    <ul className="ob-deck-ch-rows">
                      {tier.channels.map((channel) => {
                        const key = channelKey(channel.channel);
                        const shift = beforeAfterMap.get(
                          channel.channel.toLowerCase(),
                        );
                        const detail = channel.why ?? channel.buyer;
                        return (
                          <li key={channel.channel} className="ob-deck-ch-row">
                            <span className="ob-deck-ch-name">
                              {key ? (
                                <ChannelIcon channel={key} size={16} />
                              ) : null}
                              <strong>{channelLabel(channel.channel)}</strong>
                            </span>
                            <span className="ob-deck-ch-cadence num">
                              {channel.cadence}
                            </span>
                            {detail || shift ? (
                              <span className="ob-deck-ch-why">
                                {detail ??
                                  (shift
                                    ? `${shift.before} to ${shift.after}`
                                    : null)}
                              </span>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </div>

              {leftOut.length > 0 ? (
                <div className="ob-deck-leftout">
                  <span className="ob-deck-box-label">
                    Intentionally skipped
                  </span>
                  <ul className="ob-deck-leftout-list">
                    {leftOut.slice(0, 3).map((item) => (
                      <li key={item.channel}>
                        <strong>{channelLabel(item.channel)}:</strong>{" "}
                        {item.why}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}

          {shows("proof") ? (
            <div {...slideProps("proof")}>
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
                      const inner = (
                        <>
                          <span className="ob-deck-example-top">
                            <span className="ob-deck-example-meta">
                              {key ? (
                                <ChannelIcon channel={key} size={14} />
                              ) : null}
                              {label}
                            </span>
                            {onOpenEntry ? (
                              <span className="ob-deck-example-cta">
                                Preview
                                <ArrowRight size={12} aria-hidden="true" />
                              </span>
                            ) : null}
                          </span>
                          <span className="ob-deck-example-title">
                            {stripCmoInternalIds(entry.title)}
                          </span>
                          {entry.hook ? (
                            <span className="ob-small muted">
                              {stripCmoInternalIds(entry.hook)}
                            </span>
                          ) : null}
                        </>
                      );
                      return onOpenEntry ? (
                        <button
                          key={entry.id}
                          type="button"
                          className="ob-deck-example ob-deck-example-btn"
                          onClick={() => onOpenEntry(entry)}
                        >
                          {inner}
                        </button>
                      ) : (
                        <div key={entry.id} className="ob-deck-example">
                          {inner}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}
              {measures.length > 0 ? (
                <div className="ob-deck-block">
                  <span className="ob-deck-box-label">What we measure</span>
                  {hasUnmeasured ? (
                    <p className="ob-small muted">
                      {approved
                        ? "Connect these on Channels and Results so Cuso tracks live numbers."
                        : "You connect these on Launch after you approve your strategy."}
                    </p>
                  ) : null}
                  <ul className="ob-deck-metrics">
                    {measures.map((measure) => (
                      <li key={measure.label} className="ob-deck-metric">
                        <span className="ob-small muted">{measure.label}</span>
                        <strong>{measure.value}</strong>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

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

/**
 * Compact visual tapering funnel inside the Strategy Deck: narrowing SVG slices
 * paired with each stage's goal, channel icons, action, and share/metric.
 */
function DeckFunnel({
  stages,
  shares,
}: {
  stages: Stage[];
  shares: Map<string, number> | null;
}) {
  const count = Math.max(stages.length, 1);
  const height = count * FUNNEL_SLICE_HEIGHT;
  const edge = (at: number) => ((100 - FUNNEL_END) / 2) * (at / count);

  return (
    <div className="ob-deck-funnel">
      <div
        className="ob-deck-funnel-shape"
        style={{ aspectRatio: `100 / ${height}` }}
        aria-hidden="true"
      >
        <svg viewBox={`0 0 100 ${height}`}>
          {stages.map((stage, index) => {
            const [top, bottom] = [edge(index), edge(index + 1)];
            const [y0, y1] = [
              index * FUNNEL_SLICE_HEIGHT,
              (index + 1) * FUNNEL_SLICE_HEIGHT,
            ];
            return (
              <polygon
                key={stage.stage}
                className={`sc-segment ${funnelSliceFill(index, stages.length)}`}
                points={`${top},${y0} ${100 - top},${y0} ${100 - bottom},${y1} ${bottom},${y1}`}
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </svg>
        {stages.map((stage, index) => (
          <span
            key={stage.stage}
            className={`ob-deck-funnel-slice-label ${funnelSliceFill(index, stages.length)}`}
            style={{ top: `${((index + 0.5) / count) * 100}%` }}
          >
            {stageLabel(stage.stage)}
          </span>
        ))}
      </div>

      <ol className="ob-deck-funnel-steps">
        {stages.map((stage, index) => {
          const fill = funnelSliceFill(index, stages.length);
          const share = shares?.get(stage.stage);
          const metricNote =
            stage.measure?.value?.trim() ||
            (share !== undefined ? `${share}% of posts` : null);
          const stageChannels = (stage.channels ?? [])
            .map((item) => channelKey(item))
            .filter((item): item is NonNullable<typeof item> => item !== null);
          return (
            <li key={stage.stage} className="ob-deck-funnel-step" tabIndex={0}>
              <div className="ob-deck-funnel-step-head">
                <span className={`sc-stage-number num ${fill}`}>
                  {index + 1}
                </span>
                <strong className="ob-deck-funnel-step-name">
                  {stageLabel(stage.stage)}
                </strong>
                {stageChannels.length > 0 ? (
                  <span className="ob-deck-funnel-icons">
                    {stageChannels.slice(0, 4).map((key) => (
                      <ChannelIcon key={key} channel={key} size={13} />
                    ))}
                  </span>
                ) : null}
                {metricNote ? (
                  <span className="ob-deck-funnel-metric num">
                    {metricNote}
                  </span>
                ) : null}
              </div>
              <p className="ob-deck-funnel-goal">{stage.goal}</p>
              {stage.cusoDoes ? (
                <p className="ob-small muted">{stage.cusoDoes}</p>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
