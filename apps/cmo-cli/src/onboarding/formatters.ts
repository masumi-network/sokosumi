import type {
  BrandBrainPayload,
  ChannelsStatusResponse,
  OnboardingStatusPayload,
  PlanCatalogEntry,
  StrategyPlanPayload,
} from "./state.js";

const SOCIAL_CHANNEL_KEYS = new Set([
  "x",
  "twitter",
  "linkedin",
  "instagram",
  "facebook",
  "youtube",
  "tiktok",
]);

const CHANNEL_LABELS: Record<string, string> = {
  x: "X",
  twitter: "X",
  linkedin: "LinkedIn",
  instagram: "Instagram",
  facebook: "Facebook",
  youtube: "YouTube",
  tiktok: "TikTok",
  blog: "Blog / SEO",
  seo: "Blog / SEO",
  newsletter: "Newsletter",
  email: "Newsletter",
};

export function normalizeChannelKey(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (lower === "twitter") return "x";
  return lower;
}

export function channelDisplayName(raw: string): string {
  const key = normalizeChannelKey(raw);
  return CHANNEL_LABELS[key] ?? raw;
}

export function isSocialChannelKey(raw: string): boolean {
  return SOCIAL_CHANNEL_KEYS.has(normalizeChannelKey(raw));
}

export function wrapText(text: string, width = 74): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const words = clean.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= width) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function formatBrandQuickRead(
  brain: BrandBrainPayload | null | undefined,
  expanded = false,
): string[] {
  if (!brain) {
    return ["Brand Brain is still loading..."];
  }
  const lines: string[] = [];
  const positioning = brain.reveal?.positioning || brain.summary;
  if (positioning) {
    lines.push("Summary:");
    for (const line of wrapText(positioning, 72)) {
      lines.push(`  ${line}`);
    }
  }
  if (brain.audience && brain.audience.length > 0) {
    lines.push("", "Audience:");
    for (const item of brain.audience.slice(0, expanded ? 10 : 3)) {
      lines.push(`  - ${item}`);
    }
  }
  if (brain.voice?.tone) {
    lines.push("", "Brand Voice:");
    for (const line of wrapText(brain.voice.tone, 72)) {
      lines.push(`  ${line}`);
    }
  }
  if (expanded) {
    if (brain.products && brain.products.length > 0) {
      lines.push("", "Products:");
      for (const prod of brain.products.slice(0, 5)) {
        const label = [prod.name, prod.summary].filter(Boolean).join(" — ");
        if (label) lines.push(`  - ${label}`);
      }
    }
    if (brain.offers && brain.offers.length > 0) {
      lines.push("", "Offers:");
      for (const offer of brain.offers.slice(0, 5)) {
        const label = [offer.name, offer.summary].filter(Boolean).join(" — ");
        if (label) lines.push(`  - ${label}`);
      }
    }
    if (brain.voice?.examples && brain.voice.examples.length > 0) {
      lines.push("", "Approved Lines:");
      for (const ex of brain.voice.examples.slice(0, 4)) {
        lines.push(`  "${ex}"`);
      }
    }
  }
  return lines.length > 0 ? lines : ["Brand Brain ready for confirmation."];
}

export const STRATEGY_SLIDE_TITLES = [
  "1 Thesis",
  "2 Target customer",
  "3 The offer",
  "4 The funnel",
  "5 Channels",
  "6 Examples & tracking",
] as const;

function renderSegmentedBar(
  items: Array<{ topic: string; share: number }>,
  width = 24,
): string[] {
  if (items.length === 0) return [];
  const total = items.reduce((acc, item) => acc + Math.max(0, item.share), 0);
  if (total <= 0) return [];
  const glyphs = ["█", "▓", "▒", "░"];
  let bar = "";
  const legend: string[] = [];
  items.slice(0, 4).forEach((item, idx) => {
    const pct = Math.round((Math.max(0, item.share) / total) * 100);
    const cols = Math.max(
      1,
      Math.round((Math.max(0, item.share) / total) * width),
    );
    const glyph = glyphs[idx % glyphs.length]!;
    bar += glyph.repeat(cols);
    legend.push(`${glyph} ${pct}% ${item.topic}`);
  });
  return [`  ${bar.slice(0, width)}`, `  ${legend.join(" · ")}`];
}

/**
 * Renders one of the 6 web-parity Strategy Deck slides formatted cleanly
 * within 76 columns for 80x24 terminals.
 */
export function formatStrategySlide(
  slideIndex: number,
  strategy: StrategyPlanPayload | null | undefined,
): { title: string; lines: string[] } {
  const clamped = Math.max(0, Math.min(5, slideIndex));
  const title = STRATEGY_SLIDE_TITLES[clamped]!;

  if (!strategy) {
    return { title, lines: ["No strategy loaded yet."] };
  }

  switch (clamped) {
    case 0: {
      // Slide 1: Thesis
      const lines: string[] = [];
      const thesis = strategy.thesis || strategy.summary;
      if (thesis) {
        lines.push("Positioning Thesis:");
        for (const l of wrapText(thesis, 72)) lines.push(`  ${l}`);
      }
      if (strategy.goal || strategy.northStar) {
        lines.push("", "North-Star Goal:");
        for (const l of wrapText(
          strategy.goal ?? strategy.northStar ?? "",
          72,
        )) {
          lines.push(`  ${l}`);
        }
      }
      if (strategy.summary && strategy.summary !== thesis) {
        lines.push("", "4-Week Narrative:");
        for (const l of wrapText(strategy.summary, 72)) lines.push(`  ${l}`);
      }
      if (strategy.ads && typeof strategy.ads.monthlyBudget === "number") {
        const cur = strategy.ads.currency ?? "USD";
        lines.push(
          "",
          `Paid Ads Budget: ${strategy.ads.monthlyBudget === 0 ? "Organic only ($0/mo)" : `${cur} ${strategy.ads.monthlyBudget.toLocaleString("en-US")}/mo`}`,
        );
      }
      return {
        title,
        lines: lines.length > 0 ? lines : ["Strategy thesis ready for review."],
      };
    }

    case 1: {
      // Slide 2: Target customer (ICP)
      const lines: string[] = [];
      const who = strategy.who;
      if (who?.summary) {
        lines.push("Ideal Customer Profile:");
        for (const l of wrapText(who.summary, 72)) lines.push(`  ${l}`);
      }
      if (who?.role) lines.push(`  Role:    ${who.role}`);
      if (who?.pain) lines.push(`  Pain:    ${who.pain}`);
      if (who?.trigger) lines.push(`  Trigger: ${who.trigger}`);
      if (who?.segments && who.segments.length > 0) {
        lines.push("", "Segments:");
        for (const seg of who.segments.slice(0, 4)) lines.push(`  - ${seg}`);
      }
      if (who?.objections && who.objections.length > 0) {
        lines.push("", "Top Objections:");
        for (const obj of who.objections.slice(0, 3)) lines.push(`  - ${obj}`);
      }
      if (strategy.topicMix && strategy.topicMix.length > 0) {
        lines.push("", "Topic Mix:", ...renderSegmentedBar(strategy.topicMix));
      }
      return {
        title,
        lines: lines.length > 0 ? lines : ["Target customer profile ready."],
      };
    }

    case 2: {
      // Slide 3: The offer
      const lines: string[] = [];
      const offer = strategy.offer;
      if (offer?.headline) {
        lines.push("Core Offer:");
        for (const l of wrapText(offer.headline, 72)) lines.push(`  ${l}`);
      }
      if (offer?.summary) {
        lines.push("");
        for (const l of wrapText(offer.summary, 72)) lines.push(`  ${l}`);
      }
      if (offer?.path && offer.path.length > 0) {
        lines.push("", `Offer Path: ${offer.path.join(" -> ")}`);
      }
      if (offer?.siteFixes && offer.siteFixes.length > 0) {
        lines.push("", "Recommended Site Fixes:");
        for (const fix of offer.siteFixes.slice(0, 4)) {
          lines.push(`  - ${fix}`);
        }
      }
      return {
        title,
        lines: lines.length > 0 ? lines : ["Offer positioning ready."],
      };
    }

    case 3: {
      // Slide 4: The funnel (tapering Unicode funnel)
      const stages = strategy.funnel ?? [];
      if (stages.length === 0) {
        return { title, lines: ["No funnel stages listed in this strategy."] };
      }
      const lines: string[] = [];
      const maxBar = 24;
      const minBar = 10;
      const count = Math.min(stages.length, 4);
      for (let i = 0; i < count; i++) {
        const st = stages[i]!;
        const width =
          count === 1
            ? maxBar
            : Math.round(maxBar - ((maxBar - minBar) * i) / (count - 1));
        const pad = Math.floor((maxBar - width) / 2);
        const bar = `${" ".repeat(pad)}${"█".repeat(width)}${" ".repeat(maxBar - width - pad)}`;
        const stageName = st.stage.toUpperCase().slice(0, 14).padEnd(14);
        const channels =
          st.channels && st.channels.length > 0
            ? st.channels.map(channelDisplayName).join(", ")
            : "";
        const target = st.target ?? st.outcome ?? st.goal ?? "";
        const meta = [channels, target].filter(Boolean).join(" · ");
        lines.push(`  ${bar}  ${stageName} ${meta.slice(0, 34)}`);
        if (st.goal && st.goal !== target) {
          lines.push(`${" ".repeat(28)}${st.goal.slice(0, 46)}`);
        }
      }
      return { title, lines };
    }

    case 4: {
      // Slide 5: Channels
      const lines: string[] = [];
      const active = (strategy.channels ?? []).filter((ch) => !ch.skipped);
      const skipped = [
        ...(strategy.channels ?? []).filter((ch) => ch.skipped),
        ...(strategy.skippedChannels ?? []),
      ];
      if (active.length > 0) {
        lines.push("Active Channels:");
        for (const ch of active.slice(0, 8)) {
          const name = channelDisplayName(ch.channel).padEnd(12);
          const role = (ch.tier || ch.role || "active").padEnd(12);
          const cadence = ch.cadence ? ` · ${ch.cadence}` : "";
          lines.push(`  ${name} [${role.trim()}]${cadence}`);
          if (ch.reason) lines.push(`    ${ch.reason.slice(0, 68)}`);
        }
      }
      if (skipped.length > 0) {
        lines.push("", "Intentionally Skipped:");
        for (const sk of skipped.slice(0, 5)) {
          const reason = sk.reason ? ` — ${sk.reason}` : "";
          lines.push(
            `  - ${channelDisplayName(sk.channel)}${reason.slice(0, 56)}`,
          );
        }
      }
      return {
        title,
        lines: lines.length > 0 ? lines : ["Channel mix ready."],
      };
    }

    default: {
      // Slide 6: Examples & tracking
      const lines: string[] = [];
      if (strategy.examples && strategy.examples.length > 0) {
        lines.push("Example Posts:");
        for (const ex of strategy.examples.slice(0, 4)) {
          const tag = [
            ex.channel ? channelDisplayName(ex.channel) : "",
            ex.format ?? "",
          ]
            .filter(Boolean)
            .join(" · ");
          const body = ex.hook || ex.title || "";
          lines.push(`  [${tag || "Post"}] ${body.slice(0, 58)}`);
        }
      }
      if (strategy.tracking && strategy.tracking.length > 0) {
        lines.push("", "Tracking & KPIs:");
        for (const tr of strategy.tracking.slice(0, 4)) {
          const name = tr.metric || tr.label || "Metric";
          const target = tr.target ? ` -> ${tr.target}` : "";
          lines.push(`  - ${name}${target}`);
        }
      }
      return {
        title,
        lines: lines.length > 0 ? lines : ["Examples & tracking ready."],
      };
    }
  }
}

export interface LaunchChannelRow {
  channel: string;
  label: string;
  isSocial: boolean;
  connected: boolean;
  connectionId?: string;
  handle?: string | null;
  mode: "connected" | "no_oauth" | "manual" | "dismissed" | "parked";
  plannedPosts: number;
}

/**
 * Merges planned calendar pieces with live channel connections and
 * manual/dismissed channel overrides for the connected-only Launch step.
 */
export function buildLaunchChannelRows(input: {
  channelsStatus: ChannelsStatusResponse | null;
  calendar?: Array<{ channel?: string | null }>;
  strategyChannels?: Array<{ channel: string; skipped?: boolean }>;
}): LaunchChannelRow[] {
  const counts = new Map<string, number>();
  for (const item of input.calendar ?? []) {
    if (!item.channel) continue;
    const key = normalizeChannelKey(item.channel);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const ch of input.strategyChannels ?? []) {
    if (ch.skipped) continue;
    const key = normalizeChannelKey(ch.channel);
    if (!counts.has(key)) counts.set(key, 0);
  }

  const activeByProvider = new Map<
    string,
    { id: string; handle?: string | null }
  >();
  for (const conn of input.channelsStatus?.channels ?? []) {
    if (conn.status === "ACTIVE") {
      const key = normalizeChannelKey(conn.provider);
      activeByProvider.set(key, {
        id: conn.id,
        handle: conn.externalHandle ?? conn.displayName ?? null,
      });
      if (!counts.has(key)) counts.set(key, 0);
    }
  }

  const manualSet = new Set(
    (input.channelsStatus?.manualChannels ?? []).map(normalizeChannelKey),
  );
  const dismissedSet = new Set(
    (input.channelsStatus?.dismissedChannels ?? []).map(normalizeChannelKey),
  );

  // If no strategy calendar is available yet, still surface common social channels
  if (counts.size === 0) {
    for (const fallback of ["linkedin", "x", "instagram"]) {
      counts.set(fallback, 0);
    }
  }

  const rows: LaunchChannelRow[] = [];
  for (const [channel, plannedPosts] of counts.entries()) {
    const isSocial = isSocialChannelKey(channel);
    const active = activeByProvider.get(channel);
    const mode: LaunchChannelRow["mode"] = !isSocial
      ? "no_oauth"
      : active
        ? "connected"
        : manualSet.has(channel)
          ? "manual"
          : dismissedSet.has(channel)
            ? "dismissed"
            : "parked";

    rows.push({
      channel,
      label: channelDisplayName(channel),
      isSocial,
      connected: Boolean(active),
      connectionId: active?.id,
      handle: active?.handle ?? null,
      mode,
      plannedPosts,
    });
  }

  // Sort: social channels first (connected, then manual, then parked, then dismissed), then non-social
  const modeRank: Record<LaunchChannelRow["mode"], number> = {
    connected: 0,
    manual: 1,
    parked: 2,
    dismissed: 3,
    no_oauth: 4,
  };
  return rows.sort((a, b) => {
    const diff = modeRank[a.mode] - modeRank[b.mode];
    if (diff !== 0) return diff;
    return b.plannedPosts - a.plannedPosts || a.label.localeCompare(b.label);
  });
}

export function formatPlanRow(plan: PlanCatalogEntry): string {
  const name = (plan.name || plan.tier).padEnd(14);
  const priceNum =
    typeof plan.priceUsd === "number"
      ? plan.priceUsd
      : typeof plan.priceAmount === "number"
        ? Math.round(plan.priceAmount / 100)
        : null;
  const price =
    priceNum !== null
      ? `$${priceNum}/${plan.interval === "year" ? "yr" : "mo"}`
      : "";
  const creditsNum = plan.monthlyCredits ?? plan.credits;
  const credits =
    typeof creditsNum === "number"
      ? `${creditsNum.toLocaleString("en-US")} credits/mo`
      : "";
  return `${name} ${price.padEnd(10)} ${credits}`;
}

export function formatOnboardingStatusText(
  payload: OnboardingStatusPayload,
): string {
  const lines: string[] = [
    "CMO.XYZ Onboarding Status",
    `  Signed in:   ${payload.authenticated ? "yes" : "no"}`,
  ];
  if (payload.businessName) {
    lines.push(
      `  Brand:       ${payload.businessName}${payload.websiteUrl ? ` (${payload.websiteUrl})` : ""}`,
    );
  }
  if (payload.stage) {
    lines.push(`  Stage:       ${payload.stage}`);
  }
  lines.push(`  Step:        ${payload.wizardStep}`);
  if (payload.projectId) {
    const p = payload.progress;
    lines.push(
      `  Progress:    brand=${p.brandBrainConfirmed ? "confirmed" : "pending"} · strategy=${p.hasApprovedStrategy ? "approved" : p.hasStrategy ? "ready" : "pending"} · plan=${p.subscriptionActive || p.hasTesterCredits ? "active" : "pending"} · channels=${p.connectedChannels.length}`,
    );
  }
  lines.push("", `Next: ${payload.nextAction}`);
  return lines.join("\n");
}
