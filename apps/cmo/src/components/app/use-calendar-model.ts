import type { CmoOverview } from "@sokosumi/core-client";
import { useCallback, useMemo, useRef, useState } from "react";
import { useLoaded } from "../../hooks/effects/use-loaded";
import { useScrollIntoViewWhen } from "../../hooks/effects/use-scroll-into-view-when";
import { isGeneratedAd } from "../../lib/ads";
import {
  connectedNetworks,
  isSocialProvider,
  pieceMade,
  planWeeks,
  waitsForNetwork,
} from "../../lib/calendar";
import {
  type CmoCommercial,
  COMMERCIAL_FILTER_KEY,
  commercialMatchesPillar,
  parseCommercialCalendarId,
  weeksWithCommercials,
} from "../../lib/commercials";
import {
  dismissedChannelSet,
  isDismissedIdea,
  parkedByChannel,
  parkedEntryIds,
  rollingHorizonDays,
  upcomingEntryIds,
} from "../../lib/parked";
import {
  liveMonthGeneration,
  monthGivenUp,
  planningLine,
} from "../../lib/production";
import { isAd, monthAdCount } from "../../lib/strategy";
import { dayIn, monthMade, waitingLine } from "../../lib/today";

type Strategy = NonNullable<CmoOverview["strategy"]>;
export const AD_FILTER = "all-ads";

type Entry = Strategy["calendar"][number];

function samePillar(named: string | undefined, pillar: string): boolean {
  return named?.trim().toLowerCase() === pillar.trim().toLowerCase();
}

/**
 * Whether a calendar entry belongs to an unconnected social channel: either
 * parked without credits spent yet, or already generated/scheduled on a social
 * network that is not currently connected. Published history stays visible.
 */
function isUnconnectedEntry(
  entry: Entry,
  parked: ReadonlySet<string>,
  connected: readonly string[],
): boolean {
  if (parked.has(entry.id) || waitsForNetwork(entry, connected) !== null) {
    return true;
  }
  const key = entry.channel.toLowerCase();
  return (
    entry.status !== "published" &&
    isSocialProvider(key) &&
    !connected.includes(key)
  );
}

/**
 * The calendar page's state and what it derives from the overview: the
 * filters, the pieces shown, the open piece and the status line. With no
 * strategy and no commercial there is nothing to show yet, so it stops at
 * `empty`.
 */
export function useCalendarModel({
  overview,
  loadCommercial,
  onGenerateEntry,
  onConnect,
  onConnectChannel,
  initialOpenId = null,
  now,
}: {
  overview: CmoOverview;
  loadCommercial?: (jobId: string) => Promise<CmoCommercial | null>;
  onGenerateEntry?: (entryId: string) => Promise<string | null>;
  onConnect?: () => void;
  onConnectChannel?: (channel: string) => Promise<string | null>;
  initialOpenId?: string | null;
  now?: Date;
}) {
  // The month being made; a change waiting for approval does not empty it.
  const strategy = overview.approvedStrategy ?? overview.strategy;
  useScrollIntoViewWhen(
    () => document.getElementById("waiting-" + initialOpenId),
    !!initialOpenId?.startsWith("draft-"),
    { block: "center" },
  );
  const [channel, setChannel] = useState<string | null>(null);
  const [pillar, setPillar] = useState<string | null>(null);
  const [showParked, setShowParked] = useState(true);
  const [expandedParkedWeeks, setExpandedParkedWeeks] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const toggleParkedWeek = (weekKey: string) => {
    setExpandedParkedWeeks((prev) => {
      const next = new Set(prev);
      if (next.has(weekKey)) next.delete(weekKey);
      else next.add(weekKey);
      return next;
    });
  };
  const [openId, setOpenId] = useState<string | null>(initialOpenId);
  const [queuedIds, setQueuedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // What the plan bought does not make waits for a bigger plan, off the month.
  const beyond = useMemo(
    () => new Set(overview.production.beyondPlan),
    [overview.production.beyondPlan],
  );
  const withoutPicture = useMemo(
    () => new Set(overview.production.withoutPicture),
    [overview.production.withoutPicture],
  );
  const parked = useMemo(() => parkedEntryIds(overview), [overview]);
  const upcoming = useMemo(() => upcomingEntryIds(overview), [overview]);
  const horizonDays = rollingHorizonDays(overview);
  const dismissed = useMemo(() => dismissedChannelSet(overview), [overview]);
  const connected = useMemo(
    () => connectedNetworks(overview.channels),
    [overview.channels],
  );
  const today = dayIn(overview.timeZone, now);
  // A stopped month writes nothing more: a piece with no words yet says so. A
  // written piece can still be getting its picture, so it stays "Being made".
  const stoppedState =
    overview.production.state !== "stuck"
      ? "Being made"
      : monthGivenUp(overview.production)
        ? "Couldn't be created"
        : "Not created yet";
  const live = useMemo(
    () =>
      (strategy?.calendar ?? [])
        .filter(
          (entry) =>
            entry.status !== "skipped" &&
            !beyond.has(entry.id) &&
            !isDismissedIdea(entry, dismissed, connected),
        )
        .sort(
          (a, b) =>
            a.date.localeCompare(b.date) ||
            (a.time ?? "").localeCompare(b.time ?? ""),
        ),
    [strategy, beyond, dismissed, connected],
  );
  const parkedChannels = useMemo(() => parkedByChannel(overview), [overview]);
  const parkedTotal = parkedChannels.reduce((sum, item) => sum + item.count, 0);
  const unconnectedTotal = useMemo(
    () =>
      live.filter((entry) => isUnconnectedEntry(entry, parked, connected))
        .length,
    [live, parked, connected],
  );
  const visible = useMemo(
    () =>
      showParked
        ? live
        : live.filter((entry) => !isUnconnectedEntry(entry, parked, connected)),
    [live, parked, connected, showParked],
  );
  const channels = useMemo(
    () => [...new Set(visible.map((entry) => entry.channel))],
    [visible],
  );
  const openCommercialJobId = strategy?.calendar.some(
    (entry) => entry.id === openId,
  )
    ? null
    : parseCommercialCalendarId(openId);
  const missingId =
    openCommercialJobId &&
    !overview.commercials?.some((item) => item.id === openCommercialJobId)
      ? openCommercialJobId
      : null;
  const loadFocused = useCallback(
    () =>
      missingId && loadCommercial
        ? loadCommercial(missingId)
        : Promise.resolve(null),
    [missingId, loadCommercial],
  );
  const { value: loaded } = useLoaded(
    missingId && loadCommercial ? loadFocused : null,
    {
      resetKey: overview.calendarRevision,
    },
  );
  const focused = loaded?.id === missingId ? loaded : null;
  const commercials = useMemo(
    () =>
      focused
        ? [...(overview.commercials ?? []), focused]
        : (overview.commercials ?? []),
    [overview.commercials, focused],
  );
  const forChannelCounts = useMemo(
    () =>
      pillar
        ? visible.filter((entry) => samePillar(entry.pillar, pillar))
        : visible,
    [visible, pillar],
  );
  const forPillarCounts = useMemo(
    () =>
      channel === COMMERCIAL_FILTER_KEY
        ? []
        : channel
          ? visible.filter((entry) =>
              channel === AD_FILTER ? isAd(entry) : entry.channel === channel,
            )
          : visible,
    [visible, channel],
  );
  const commercialsForChannelCount = useMemo(
    () =>
      pillar
        ? commercials.filter((item) => commercialMatchesPillar(item, pillar))
        : commercials,
    [commercials, pillar],
  );
  const commercialsForPillarCounts = useMemo(
    () =>
      channel === null || channel === COMMERCIAL_FILTER_KEY ? commercials : [],
    [commercials, channel],
  );
  const shown = pillar
    ? forPillarCounts.filter((entry) => samePillar(entry.pillar, pillar))
    : forPillarCounts;
  const shownCommercials =
    channel === null || channel === COMMERCIAL_FILTER_KEY
      ? commercialsForChannelCount
      : [];
  const pillars = strategy?.pillars ?? [];
  const weeks = useMemo(
    () => weeksWithCommercials(planWeeks(visible), commercials),
    [visible, commercials],
  );
  const thisWeek = useRef<HTMLElement>(null);
  // The month opens on this week, not on weeks already gone out.
  useScrollIntoViewWhen(thisWeek, !initialOpenId?.startsWith("draft-"), {
    block: "start",
  });

  if (!strategy && commercials.length === 0) return { empty: true as const };

  const mediaFor = (entry: Entry) =>
    overview.media.find((item) => item.entryId === entry.id);
  const hasMissingVisual = (entry: Entry) =>
    entry.status === "draft" &&
    withoutPicture.has(entry.id) &&
    !mediaFor(entry);
  const made = (entry: Entry) =>
    isGeneratedAd(entry) ||
    pieceMade(entry, Boolean(mediaFor(entry))) ||
    hasMissingVisual(entry);
  const isParked = (entry: Entry) => parked.has(entry.id) && !made(entry);
  const isUpcoming = (entry: Entry) =>
    upcoming.has(entry.id) &&
    !made(entry) &&
    !isParked(entry) &&
    !queuedIds.has(entry.id);
  const upcomingTotal = live.filter(isUpcoming).length;
  const firstUpcomingWeekIndex = weeks.findIndex((week) =>
    shown.some((entry) => week.days.includes(entry.date) && isUpcoming(entry)),
  );
  const publishing = overview.production.publishing;
  const waits = publishing ? null : waitingLine(overview);
  const liveProgress = liveMonthGeneration(overview);
  const planning = planningLine(overview.production);
  // Posts only, the count Today and the chat say; ads are counted apart.
  const { ready, total } = monthMade(overview);
  const ads = monthAdCount(live);
  const statusParts = publishing
    ? [
        `${publishing.scheduled} scheduled`,
        ...(publishing.written > 0 || publishing.paused > 0
          ? [`${publishing.written} written`, `${publishing.paused} paused`]
          : []),
        ...(upcomingTotal > 0 ? [`${upcomingTotal} planned`] : []),
        ...(overview.production.state === "running" && ready < total
          ? [`${ready} ready · ${total - ready} ${stoppedState.toLowerCase()}`]
          : []),
        ...(ads > 0 ? [ads === 1 ? "1 ad" : `${ads} ads`] : []),
        ...(beyond.size > 0
          ? [`${beyond.size} more with a bigger plan, in Settings`]
          : []),
      ]
    : [
        ...(planning
          ? liveProgress
            ? []
            : [planning]
          : [
              `${ready} ready${ready < total ? ` · ${total - ready} ${stoppedState.toLowerCase()}` : ""}`,
            ]),
        ...(upcomingTotal > 0 ? [`${upcomingTotal} planned`] : []),
        ...(parkedTotal > 0 ? [`${parkedTotal} paused`] : []),
        ...(ads > 0 ? [ads === 1 ? "1 ad" : `${ads} ads`] : []),
        ...(beyond.size > 0
          ? [`${beyond.size} more with a bigger plan, in Settings`]
          : []),
      ];
  const needsApprovalCount = publishing?.needsApproval ?? 0;
  const showConnectButton = Boolean(
    onConnect &&
      (waits ||
        unconnectedTotal > 0 ||
        (publishing && (publishing.written > 0 || publishing.paused > 0))),
  );
  const pillarStats = pillars.map(({ name }, idx) => {
    const count =
      forPillarCounts.filter((entry) => samePillar(entry.pillar, name)).length +
      commercialsForPillarCounts.filter((item) =>
        commercialMatchesPillar(item, name),
      ).length;
    return { name, count, tone: idx % 6 };
  });
  const totalPillarCount = pillarStats.reduce(
    (sum, item) => sum + item.count,
    0,
  );
  // Largest-remainder rounding so non-empty pillar shares always sum to 100%.
  const pillarRows = (() => {
    if (totalPillarCount <= 0) {
      return pillarStats.map((item) => ({ ...item, pct: 0 }));
    }
    const raw = pillarStats.map((item, idx) => {
      const scaled = item.count * 100;
      const floor = Math.floor(scaled / totalPillarCount);
      return { item, idx, floor, remainder: scaled % totalPillarCount };
    });
    let remaining = 100 - raw.reduce((sum, r) => sum + r.floor, 0);
    const byRemainder = [...raw].sort(
      (a, b) => b.remainder - a.remainder || a.idx - b.idx,
    );
    const bumps = new Set<number>();
    for (const r of byRemainder) {
      if (remaining <= 0) break;
      if (r.item.count > 0) {
        bumps.add(r.idx);
        remaining -= 1;
      }
    }
    return raw.map((r) => ({
      ...r.item,
      pct: r.floor + (bumps.has(r.idx) ? 1 : 0),
    }));
  })();
  const openCommercial = openCommercialJobId
    ? commercials.find((item) => item.id === openCommercialJobId)
    : undefined;
  const openable = shown.filter(
    (entry) => made(entry) || isParked(entry) || isUpcoming(entry),
  );
  const index = openCommercial
    ? -1
    : openable.findIndex((entry) => entry.id === openId);
  const open = index >= 0 ? openable[index] : undefined;
  const openParked = open ? isParked(open) : false;
  const openUpcoming = open ? isUpcoming(open) : false;

  async function startGenerateNow(entryId: string): Promise<string | null> {
    if (!onGenerateEntry) return null;
    const error = await onGenerateEntry(entryId);
    if (!error) {
      setQueuedIds((prev) => new Set([...prev, entryId]));
    }
    return error;
  }

  async function startConnect(target: string): Promise<string | null> {
    if (onConnectChannel) {
      return onConnectChannel(target);
    }
    onConnect?.();
    return null;
  }

  return {
    empty: false as const,
    channel,
    setChannel,
    pillar,
    setPillar,
    showParked,
    setShowParked,
    expandedParkedWeeks,
    toggleParkedWeek,
    openId,
    setOpenId,
    horizonDays,
    connected,
    today,
    stoppedState,
    parkedChannels,
    unconnectedTotal,
    visible,
    channels,
    commercials,
    forChannelCounts,
    commercialsForChannelCount,
    shown,
    shownCommercials,
    weeks,
    thisWeek,
    mediaFor,
    hasMissingVisual,
    made,
    isParked,
    isUpcoming,
    firstUpcomingWeekIndex,
    waits,
    statusParts,
    needsApprovalCount,
    showConnectButton,
    totalPillarCount,
    pillarRows,
    openCommercial,
    openable,
    index,
    open,
    openParked,
    openUpcoming,
    startGenerateNow,
    startConnect,
  };
}
