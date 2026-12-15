"use client";

import type {
  CmoOverview,
  ProjectTrendBreakout,
  ProjectTrendPostDetail,
  ProjectTrendRisingFormat,
  ProjectTrendSource,
} from "@sokosumi/core-client";
import {
  ArrowUpRight,
  Eye,
  Flame,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  TrendingUp,
  X,
} from "lucide-react";
import { useCallback, useId, useRef, useState } from "react";
import { useAutoDiscoverTrends } from "../../hooks/effects/use-auto-discover-trends";
import { useLoaded } from "../../hooks/effects/use-loaded";
import { useModalDialog } from "../../hooks/effects/use-modal-dialog";
import { useTrendsWatchlistJump } from "../../hooks/effects/use-trends-watchlist-jump";
import { AGENT_NAME } from "../../lib/agent";
import { trendsLead } from "../../lib/page-lead";
import {
  buildAdaptWithCusoPrompt,
  buildUseTrendInStrategyPrompt,
  formatBreakoutBadge,
  formatCompactNumber,
  formatPostMetrics,
  formatRefreshSummary,
  formatTrendHandle,
  MAX_TREND_SOURCES,
  safeExternalUrl,
  TREND_PLATFORMS,
  TREND_ROLES,
  TREND_SCOPES,
  TREND_WINDOWS,
  type TrendActions,
  type TrendPlatform,
  type TrendRole,
  type TrendScopeFilter,
  type TrendWindowDays,
  trendFormatLabel,
  trendHookLabel,
  trendMomentumLabel,
  trendPlatformLabel,
  trendPlatformPlaceholder,
  trendRisingScopeLabel,
  trendRoleLabel,
  trendSourceScopeLabel,
  trendStatusLabel,
} from "../../lib/trends";
import { ChannelIcon } from "../channel-icon";
import { StatusDisc } from "../status";
import { SubmitButton } from "../submit-button";
import { PageLead } from "./page-lead";

interface TrendsPageProps {
  overview: CmoOverview;
  actions: TrendActions;
  compose: (text: string) => void;
}

type TrendsTab = "feed" | "watchlist";

const TREND_TABS: readonly TrendsTab[] = ["feed", "watchlist"];

function shortDay(at: Date | string): string {
  return new Date(at).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

function accountStatusTone(
  status: ProjectTrendSource["account"]["status"],
): "ok" | "warn" | "fail" | null {
  if (status === "ACTIVE") return "ok";
  if (status === "NOT_FOUND" || status === "PRIVATE") return "warn";
  return null;
}

function risingFormatKey(item: ProjectTrendRisingFormat): string {
  return `${item.nicheKey}\0${item.platform}\0${item.formatArchetype}\0${item.hookType}`;
}

/**
 * What's working (Trend Radar): editorial breakout feed, scannable rising
 * formats strip, post inspection drawer, and a dedicated Watched accounts tab.
 */
export function TrendsPage({ overview, actions, compose }: TrendsPageProps) {
  const { loadBreakouts, loadWatchlist } = actions;
  const tabsId = useId();
  const [activeTab, setActiveTab] = useState<TrendsTab>("feed");
  const [watchlistFocusSeq, setWatchlistFocusSeq] = useState(0);
  const [scope, setScope] = useState<TrendScopeFilter>("all");
  const [platform, setPlatform] = useState<TrendPlatform | null>(null);
  const [windowDays, setWindowDays] = useState<TrendWindowDays>(14);
  const [selectedFormat, setSelectedFormat] =
    useState<ProjectTrendRisingFormat | null>(null);
  const [inspectedBreakout, setInspectedBreakout] = useState<{
    breakout: ProjectTrendBreakout;
    version: number;
  } | null>(null);
  const [detailCache, setDetailCache] = useState<{
    key: string;
    post: ProjectTrendPostDetail;
  } | null>(null);
  const [detailLoadingKey, setDetailLoadingKey] = useState<string | null>(null);
  const [detailErrorState, setDetailErrorState] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [discoverNote, setDiscoverNote] = useState<string | null>(null);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const handleInputRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<Record<TrendsTab, HTMLButtonElement | null>>({
    feed: null,
    watchlist: null,
  });
  const fetchSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const discoveringRef = useRef(false);
  const refreshingRef = useRef(false);

  const filterKey = `${scope}:${platform ?? "all"}:${windowDays}`;

  const fetchWatchlist = useCallback(() => loadWatchlist(), [loadWatchlist]);
  const watchlistState = useLoaded(fetchWatchlist);

  const fetchBreakouts = useCallback(async () => {
    const result = await loadBreakouts({
      platform: platform ?? undefined,
      windowDays,
      ...(scope !== "all" ? { scope } : {}),
    });
    fetchSeqRef.current += 1;
    return { key: filterKey, version: fetchSeqRef.current, result };
  }, [loadBreakouts, platform, windowDays, scope, filterKey]);
  const breakoutsState = useLoaded(fetchBreakouts);

  const watchlistResult = watchlistState.value;
  const watchlist = watchlistResult?.watchlist ?? null;
  const watchlistError = watchlistState.failed
    ? "Could not load your watched accounts. Try again."
    : (watchlistResult?.error ?? null);

  const breakoutsLoaded = breakoutsState.value;
  const breakoutsVersion = breakoutsLoaded?.version ?? 0;
  const breakoutsResult = breakoutsLoaded?.result ?? null;
  const breakoutsData = breakoutsResult?.data ?? null;
  const breakoutsError = breakoutsState.failed
    ? "Could not load what's working right now. Try again."
    : (breakoutsResult?.error ?? null);

  const breakouts = breakoutsData?.breakouts ?? [];
  const risingFormats = breakoutsData?.risingFormats ?? [];
  const watchedSources = watchlist?.sources ?? [];
  const maxSources = watchlist?.maxSources ?? MAX_TREND_SOURCES;
  const remainingSlots =
    watchlist?.remainingSlots ??
    Math.max(0, maxSources - watchedSources.length);
  const initialLoading =
    (!breakoutsState.failed && breakoutsLoaded === null) ||
    (!watchlistState.failed && watchlistResult === null);
  const updatingFilters =
    !breakoutsState.failed &&
    breakoutsLoaded !== null &&
    breakoutsLoaded.key !== filterKey;
  const breakoutsFailed = breakoutsData === null && breakoutsError !== null;
  const watchlistFailed = watchlist === null && watchlistError !== null;

  const openWatchlistTab = useCallback((focusInput: boolean) => {
    setActiveTab("watchlist");
    if (focusInput) {
      setWatchlistFocusSeq((seq) => seq + 1);
    }
  }, []);

  useTrendsWatchlistJump({
    hash: "#trend-watchlist",
    onHashMatch: () => openWatchlistTab(true),
    focusSeq: watchlistFocusSeq,
    watchlistVisible: !initialLoading && activeTab === "watchlist",
    inputRef: handleInputRef,
  });

  const handleRefresh = useCallback(async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    setRefreshNote(null);
    setRefreshError(null);
    try {
      const result = await actions.refresh();
      if (result.error || !result.summary) {
        setRefreshError(
          result.error ??
            "Could not refresh your watchlist right now. Try again.",
        );
      } else {
        setRefreshNote(formatRefreshSummary(result.summary));
        setInspectedBreakout(null);
        setDetailCache(null);
        setDetailErrorState(null);
        watchlistState.reload();
        breakoutsState.reload();
      }
    } catch {
      setRefreshError("Could not refresh your watchlist right now. Try again.");
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  }, [actions, breakoutsState, watchlistState]);

  const handleDiscover = useCallback(
    async (onlyIfNeverSeeded: boolean) => {
      if (discoveringRef.current) return;
      discoveringRef.current = true;
      setDiscovering(true);
      setDiscoverNote(null);
      setDiscoverError(null);
      try {
        const response = await actions.discoverSources({
          onlyIfNeverSeeded,
        });
        if (response.error || !response.result) {
          if (!onlyIfNeverSeeded) {
            setDiscoverError(
              response.error ??
                "Could not find accounts for your market right now. Try again.",
            );
          }
          return;
        }
        if (response.result.added > 0) {
          const added = response.result.added;
          setDiscoverNote(
            `${AGENT_NAME} added ${added} ${added === 1 ? "account" : "accounts"} in your market.`,
          );
          watchlistState.reload();
          breakoutsState.reload();
          void handleRefresh();
        } else if (!onlyIfNeverSeeded) {
          setDiscoverNote(
            "No new accounts to add right now. You can still add a specific handle below.",
          );
        }
      } catch {
        if (!onlyIfNeverSeeded) {
          setDiscoverError(
            "Could not find accounts for your market right now. Try again.",
          );
        }
      } finally {
        discoveringRef.current = false;
        setDiscovering(false);
      }
    },
    [actions, breakoutsState, handleRefresh, watchlistState],
  );

  useAutoDiscoverTrends(
    !initialLoading && watchlist !== null && watchedSources.length === 0,
    () => {
      void handleDiscover(true);
    },
  );

  async function fetchPostDetail(breakout: ProjectTrendBreakout, key: string) {
    if (detailLoadingKey === key) return;
    const seq = detailSeqRef.current + 1;
    detailSeqRef.current = seq;
    setDetailLoadingKey(key);
    setDetailErrorState(null);
    try {
      const result = await actions.loadPost(breakout.id);
      if (detailSeqRef.current !== seq) return;
      if (result.post) {
        setDetailCache({ key, post: result.post });
      } else {
        setDetailErrorState({
          key,
          message:
            result.error ?? "Could not load the full post details. Try again.",
        });
      }
    } catch {
      if (detailSeqRef.current !== seq) return;
      setDetailErrorState({
        key,
        message: "Could not load the full post details. Try again.",
      });
    } finally {
      if (detailSeqRef.current === seq) {
        setDetailLoadingKey(null);
      }
    }
  }

  function handleInspectBreakout(breakout: ProjectTrendBreakout) {
    const key = `${breakout.id}:${breakoutsVersion}`;
    setInspectedBreakout({ breakout, version: breakoutsVersion });
    if (detailCache?.key === key) return;
    void fetchPostDetail(breakout, key);
  }

  function handleTabKeyDown(
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % TREND_TABS.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + TREND_TABS.length) % TREND_TABS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = TREND_TABS.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = TREND_TABS[nextIndex];
    if (!nextTab) return;
    setActiveTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  }

  if (initialLoading) {
    return <TrendsLoading />;
  }

  if (breakoutsFailed && watchlistFailed) {
    return (
      <>
        <PageLead
          kicker="What's working"
          title="What's working did not load."
        />
        <div className="page-body">
          <section className="card">
            <p className="alert" role="alert">
              {breakoutsError}
            </p>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => {
                watchlistState.reload();
                breakoutsState.reload();
              }}
            >
              Try again
            </button>
          </section>
        </div>
      </>
    );
  }

  const lead = trendsLead({
    breakoutsCount: breakouts.length,
    risingCount: risingFormats.length,
    watchedCount: watchlist ? watchedSources.length : null,
    maxSources,
    platform,
    windowDays,
    breakoutsFailed,
    watchlistFailed,
  });

  const selectedFormatKey = selectedFormat
    ? risingFormatKey(selectedFormat)
    : null;
  const visibleBreakouts = selectedFormat
    ? breakouts.filter(
        (breakout) =>
          breakout.platform === selectedFormat.platform &&
          breakout.pattern?.formatArchetype === selectedFormat.formatArchetype,
      )
    : breakouts;

  const activeInspect =
    inspectedBreakout?.version === breakoutsVersion
      ? inspectedBreakout.breakout
      : null;
  const activeInspectKey = activeInspect
    ? `${activeInspect.id}:${breakoutsVersion}`
    : null;
  const activeDetail =
    activeInspectKey && detailCache?.key === activeInspectKey
      ? detailCache.post
      : null;
  const activeDetailLoading =
    activeInspectKey !== null && detailLoadingKey === activeInspectKey;
  const activeDetailError =
    activeInspectKey && detailErrorState?.key === activeInspectKey
      ? detailErrorState.message
      : null;

  return (
    <>
      <PageLead {...lead}>
        <div className="trend-lead-actions">
          {watchlist !== null ? (
            <a
              href="#trend-watchlist"
              className="button button-secondary button-small"
              onClick={(event) => {
                event.preventDefault();
                openWatchlistTab(true);
              }}
            >
              <Eye size={14} aria-hidden="true" />
              <span>Watchlist</span>
              <span className="num">
                ({watchedSources.length} / {maxSources})
              </span>
            </a>
          ) : null}
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={refreshing}
            onClick={handleRefresh}
          >
            <RefreshCw
              size={14}
              className={refreshing ? "spin" : undefined}
              aria-hidden="true"
            />
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </PageLead>

      <div className="page-body trend-page">
        <div className="trend-tabs-bar">
          <div
            className="trend-tabs"
            role="tablist"
            aria-label="What's working sections"
          >
            <button
              ref={(el) => {
                tabRefs.current.feed = el;
              }}
              id={`${tabsId}-feed-tab`}
              type="button"
              role="tab"
              className="trend-tab"
              aria-selected={activeTab === "feed"}
              tabIndex={activeTab === "feed" ? 0 : -1}
              onClick={() => setActiveTab("feed")}
              onKeyDown={(event) => handleTabKeyDown(event, 0)}
            >
              <span>What&apos;s working</span>
              {breakouts.length > 0 ? (
                <span className="trend-tab-count num">{breakouts.length}</span>
              ) : null}
            </button>
            <button
              ref={(el) => {
                tabRefs.current.watchlist = el;
              }}
              id={`${tabsId}-watchlist-tab`}
              type="button"
              role="tab"
              className="trend-tab"
              aria-selected={activeTab === "watchlist"}
              tabIndex={activeTab === "watchlist" ? 0 : -1}
              onClick={() => setActiveTab("watchlist")}
              onKeyDown={(event) => handleTabKeyDown(event, 1)}
            >
              <span>Watched accounts</span>
              {watchlist !== null ? (
                <span className="trend-tab-count num">
                  {watchedSources.length} / {maxSources}
                </span>
              ) : null}
            </button>
          </div>
        </div>

        {discoverError ? (
          <p className="alert" role="alert">
            {discoverError}
          </p>
        ) : null}
        {discoverNote ? (
          <p className="alert" role="status">
            {discoverNote}
          </p>
        ) : null}
        {refreshError ? (
          <p className="alert" role="alert">
            {refreshError}
          </p>
        ) : null}
        {refreshNote ? (
          <p className="alert" role="status">
            {refreshNote}
          </p>
        ) : null}

        {activeTab === "feed" ? (
          <div
            className="trend-panel"
            role="tabpanel"
            aria-labelledby={`${tabsId}-feed-tab`}
          >
            {watchlistFailed && watchlistError ? (
              <div className="trend-inline-alert" role="alert">
                <span>{watchlistError}</span>
                <button
                  type="button"
                  className="button button-ghost button-small"
                  onClick={watchlistState.reload}
                >
                  Try again
                </button>
              </div>
            ) : null}

            <div className="trend-toolbar">
              <div className="trend-toolbar-top">
                <div
                  className="trend-segmented"
                  role="group"
                  aria-label="Trend lens"
                >
                  {TREND_SCOPES.map((option) => (
                    <button
                      key={option.key}
                      type="button"
                      className="trend-seg-btn"
                      aria-pressed={scope === option.key}
                      onClick={() => {
                        setScope(option.key);
                        setSelectedFormat(null);
                      }}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                <div
                  className="trend-segmented trend-windows"
                  role="group"
                  aria-label="Time window"
                >
                  {TREND_WINDOWS.map((days) => (
                    <button
                      key={days}
                      type="button"
                      className="trend-seg-btn num"
                      aria-pressed={windowDays === days}
                      onClick={() => setWindowDays(days)}
                    >
                      {days}d
                    </button>
                  ))}
                </div>
              </div>

              <div
                className="trend-toolbar-platforms"
                role="group"
                aria-label="Network"
              >
                <button
                  type="button"
                  className="cal-filter"
                  aria-pressed={platform === null}
                  onClick={() => setPlatform(null)}
                >
                  All
                </button>
                {TREND_PLATFORMS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    className="cal-filter"
                    aria-pressed={platform === key}
                    onClick={() => {
                      setPlatform(key);
                      if (selectedFormat && selectedFormat.platform !== key) {
                        setSelectedFormat(null);
                      }
                    }}
                  >
                    <ChannelIcon channel={key} size={13} />
                    {trendPlatformLabel(key)}
                  </button>
                ))}
              </div>

              {selectedFormat || updatingFilters ? (
                <div className="trend-toolbar-status">
                  {selectedFormat ? (
                    <div className="trend-format-filter">
                      <span className="note">
                        Showing{" "}
                        <b>
                          {trendFormatLabel(selectedFormat.formatArchetype)}
                        </b>{" "}
                        on {trendPlatformLabel(selectedFormat.platform)}
                      </span>
                      <button
                        type="button"
                        className="button button-ghost button-small"
                        onClick={() => setSelectedFormat(null)}
                      >
                        Clear format filter
                      </button>
                    </div>
                  ) : null}
                  {updatingFilters ? (
                    <p className="note" role="status">
                      Updating breakout posts…
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>

            {risingFormats.length > 0 ? (
              <RisingFormatsStrip
                items={risingFormats}
                selectedKey={selectedFormatKey}
                onToggle={(item) => {
                  const key = risingFormatKey(item);
                  if (selectedFormatKey === key) {
                    setSelectedFormat(null);
                    return;
                  }
                  setSelectedFormat(item);
                  setPlatform(item.platform);
                }}
                onClear={() => setSelectedFormat(null)}
              />
            ) : null}

            {breakoutsError ? (
              <section className="card">
                <h3>Breakout posts did not load</h3>
                <p className="alert" role="alert">
                  {breakoutsError}
                </p>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  onClick={breakoutsState.reload}
                >
                  Try again
                </button>
              </section>
            ) : visibleBreakouts.length === 0 ? (
              selectedFormat && breakouts.length > 0 ? (
                <section className="card">
                  <h3>
                    No {trendFormatLabel(selectedFormat.formatArchetype)}{" "}
                    breakouts shown
                  </h3>
                  <p className="muted">
                    None of the loaded breakout posts match that format right
                    now.
                  </p>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() => setSelectedFormat(null)}
                  >
                    Show all formats
                  </button>
                </section>
              ) : (
                <TrendsEmpty
                  platform={platform}
                  windowDays={windowDays}
                  watchedCount={watchlist ? watchedSources.length : null}
                  maxSources={maxSources}
                  discovering={discovering}
                  refreshing={refreshing}
                  onClearPlatform={() => setPlatform(null)}
                  onWidenWindow={() => setWindowDays(30)}
                  onDiscover={() => void handleDiscover(false)}
                  onAddAccount={() => openWatchlistTab(true)}
                  onRefresh={handleRefresh}
                />
              )
            ) : (
              <div className="trend-feed">
                {visibleBreakouts.map((breakout) => (
                  <BreakoutCard
                    key={`${breakout.id}:${breakoutsVersion}`}
                    breakout={breakout}
                    businessName={overview.businessName}
                    onInspect={() => handleInspectBreakout(breakout)}
                    compose={compose}
                  />
                ))}
              </div>
            )}
          </div>
        ) : (
          <div
            className="trend-panel"
            id="trend-watchlist"
            role="tabpanel"
            aria-labelledby={`${tabsId}-watchlist-tab`}
          >
            <WatchlistPanel
              loaded={watchlist !== null}
              sources={watchedSources}
              maxSources={maxSources}
              remainingSlots={remainingSlots}
              loadError={watchlistError}
              discovering={discovering}
              handleInputRef={handleInputRef}
              onDiscover={() => void handleDiscover(false)}
              onReload={() => {
                watchlistState.reload();
                breakoutsState.reload();
              }}
              addSource={actions.addSource}
              removeSource={actions.removeSource}
            />
          </div>
        )}
      </div>

      {activeInspect ? (
        <BreakoutDetailSheet
          breakout={activeInspect}
          businessName={overview.businessName}
          detail={activeDetail}
          loading={activeDetailLoading}
          error={activeDetailError}
          onRetry={() => {
            if (activeInspectKey) {
              void fetchPostDetail(activeInspect, activeInspectKey);
            }
          }}
          onClose={() => setInspectedBreakout(null)}
          compose={(prompt) => {
            setInspectedBreakout(null);
            compose(prompt);
          }}
        />
      ) : null}
    </>
  );
}

function TrendsLoading() {
  return (
    <>
      <PageLead kicker="What's working" title="Reading breakout posts." />
      <div className="page-body" aria-busy="true">
        <span className="sr-only">Loading what&apos;s working</span>
        {[0, 1, 2].map((box) => (
          <div key={box} className="comp-skeleton" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        ))}
      </div>
    </>
  );
}

function RisingFormatsStrip({
  items,
  selectedKey,
  onToggle,
  onClear,
}: {
  items: readonly ProjectTrendRisingFormat[];
  selectedKey: string | null;
  onToggle: (item: ProjectTrendRisingFormat) => void;
  onClear: () => void;
}) {
  return (
    <section className="trend-rising-section" aria-label="Rising formats">
      <div className="trend-section-head">
        <div className="trend-section-title-row">
          <h2 className="trend-section-title">Rising formats</h2>
          <span className="note">Breaking out across 3 or more accounts</span>
        </div>
        {selectedKey ? (
          <button
            type="button"
            className="button button-ghost button-small"
            onClick={onClear}
          >
            Clear format filter
          </button>
        ) : null}
      </div>
      <div className="trend-rising-strip">
        {items.map((item) => {
          const key = risingFormatKey(item);
          const selected = selectedKey === key;
          return (
            <button
              key={key}
              type="button"
              className="trend-rising-item"
              aria-pressed={selected}
              onClick={() => onToggle(item)}
            >
              <span className="trend-rising-top">
                <span className="trend-rising-platform">
                  <ChannelIcon channel={item.platform} size={13} />
                  <span>{trendPlatformLabel(item.platform)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{trendRisingScopeLabel(item.nicheKey)}</span>
                </span>
                <span className="trend-rising-momentum num">
                  <TrendingUp size={12} aria-hidden="true" />
                  {trendMomentumLabel(item.trendStatus, item.velocity)}
                </span>
              </span>
              <span className="trend-rising-name">
                <b>{trendFormatLabel(item.formatArchetype)}</b>
                <span className="note"> · {trendHookLabel(item.hookType)}</span>
              </span>
              <span className="note num">
                {item.uniqueAccounts} accounts · {item.breakoutCountLast14d}{" "}
                {item.breakoutCountLast14d === 1 ? "breakout" : "breakouts"} in
                14d
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

interface TrendsEmptyProps {
  platform: TrendPlatform | null;
  windowDays: TrendWindowDays;
  watchedCount: number | null;
  maxSources: number;
  discovering: boolean;
  refreshing: boolean;
  onClearPlatform: () => void;
  onWidenWindow: () => void;
  onDiscover: () => void;
  onAddAccount: () => void;
  onRefresh: () => void;
}

function TrendsEmpty({
  platform,
  windowDays,
  watchedCount,
  maxSources,
  discovering,
  refreshing,
  onClearPlatform,
  onWidenWindow,
  onDiscover,
  onAddAccount,
  onRefresh,
}: TrendsEmptyProps) {
  if (platform) {
    return (
      <section className="card">
        <h3>No breakout posts on {trendPlatformLabel(platform)} yet</h3>
        <p className="muted">
          Nothing from your watched accounts beat its usual reach on{" "}
          {trendPlatformLabel(platform)} in the last {windowDays} days.
        </p>
        <div className="trend-actions">
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={onClearPlatform}
          >
            Show all networks
          </button>
          {windowDays !== 30 ? (
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={onWidenWindow}
            >
              Try 30 days
            </button>
          ) : null}
        </div>
      </section>
    );
  }

  if (watchedCount === null) {
    return (
      <section className="card">
        <h3>No breakout posts in the last {windowDays} days</h3>
        <p className="muted">
          Your watched accounts did not load yet. Reload them in Watched
          accounts or widen the time window.
        </p>
        {windowDays !== 30 ? (
          <div className="trend-actions">
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={onWidenWindow}
            >
              Try 30 days
            </button>
          </div>
        ) : null}
      </section>
    );
  }

  if (watchedCount === 0) {
    if (discovering) {
      return (
        <section className="card">
          <h3>Finding accounts in your market</h3>
          <p className="muted">
            {AGENT_NAME} is finding competitors and category creators in your
            market to watch.
          </p>
        </section>
      );
    }

    return (
      <section className="card">
        <h3>{AGENT_NAME} watches accounts in your market for you</h3>
        <p className="muted">
          Let {AGENT_NAME} find up to {maxSources} competitors and category
          creators to watch, or add a specific account in Watched accounts. Once
          checked, posts that beat an account&apos;s usual reach appear here
          with their opening hook, step-by-step structure and why they worked.
        </p>
        <div className="trend-actions">
          <button
            type="button"
            className="button button-small"
            disabled={discovering}
            onClick={onDiscover}
          >
            <Search size={14} aria-hidden="true" />
            Find accounts
          </button>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={onAddAccount}
          >
            <Plus size={14} aria-hidden="true" />
            Add an account
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="card">
      <h3>No breakout posts in the last {windowDays} days</h3>
      <p className="muted">
        You are watching {watchedCount}{" "}
        {watchedCount === 1 ? "account" : "accounts"}. Run a refresh to check
        for new posts or widen the time window.
      </p>
      <div className="trend-actions">
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={refreshing}
          onClick={onRefresh}
        >
          <RefreshCw
            size={14}
            className={refreshing ? "spin" : undefined}
            aria-hidden="true"
          />
          {refreshing ? "Refreshing…" : "Refresh watchlist"}
        </button>
        {windowDays !== 30 ? (
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={onWidenWindow}
          >
            Try 30 days
          </button>
        ) : null}
      </div>
    </section>
  );
}

interface BreakoutCardProps {
  breakout: ProjectTrendBreakout;
  businessName: string;
  onInspect: () => void;
  compose: (text: string) => void;
}

function BreakoutCard({
  breakout,
  businessName,
  onInspect,
  compose,
}: BreakoutCardProps) {
  const { pattern } = breakout;
  const handle = formatTrendHandle(
    breakout.platform,
    breakout.account.canonicalHandle,
    breakout.account.displayName,
  );
  const badge = formatBreakoutBadge(breakout);
  const scopeLabel = trendSourceScopeLabel(
    breakout.sourceScope,
    breakout.platform,
  );
  const metrics = formatPostMetrics(breakout);
  const safeUrl = safeExternalUrl(breakout.postUrl);

  return (
    <article className="card trend-card">
      <header className="trend-card-head">
        <div className="trend-card-author">
          <ChannelIcon channel={breakout.platform} size={15} />
          <b className="trend-handle">{handle}</b>
          <span className="note num">· {shortDay(breakout.publishedAt)}</span>
          {scopeLabel ? <span className="note">· {scopeLabel}</span> : null}
        </div>
        <span className="trend-multiplier num">
          <Flame size={12} aria-hidden="true" />
          {badge}
        </span>
      </header>

      <div className="trend-card-body">
        <h3 className="trend-title">
          {pattern
            ? pattern.patternTitle
            : `${trendPlatformLabel(breakout.platform)} breakout post`}
        </h3>

        <blockquote className="trend-quote">
          {pattern
            ? pattern.hookTemplate
            : (breakout.caption ?? "Open the original post to read it.")}
        </blockquote>
      </div>

      {pattern ? (
        <div className="trend-pattern-strip">
          <p className="trend-pattern-meta">
            <span>{trendFormatLabel(pattern.formatArchetype)}</span>
            <span className="muted" aria-hidden="true">
              {" "}
              ·{" "}
            </span>
            <span>{trendHookLabel(pattern.hookType)}</span>
          </p>
          {pattern.whyItWorked ? (
            <p className="trend-pattern-why">{pattern.whyItWorked}</p>
          ) : null}
        </div>
      ) : null}

      <footer className="trend-card-foot">
        {metrics.length > 0 ? (
          <p className="note num trend-metrics">{metrics.join(" · ")}</p>
        ) : null}
        <div className="trend-card-actions">
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() =>
              compose(buildAdaptWithCusoPrompt(breakout, businessName))
            }
          >
            Adapt with {AGENT_NAME}
          </button>
          <div className="trend-card-links">
            <button
              type="button"
              className="button button-ghost button-small"
              onClick={onInspect}
            >
              Inspect
            </button>
            {safeUrl ? (
              <a
                className="trend-ext-link"
                href={safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Open original post by ${handle}`}
              >
                Original
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>
            ) : null}
          </div>
        </div>
      </footer>
    </article>
  );
}

interface BreakoutDetailSheetProps {
  breakout: ProjectTrendBreakout;
  businessName: string;
  detail: ProjectTrendPostDetail | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onClose: () => void;
  compose: (text: string) => void;
}

function BreakoutDetailSheet({
  breakout,
  businessName,
  detail,
  loading,
  error,
  onRetry,
  onClose,
  compose,
}: BreakoutDetailSheetProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  useModalDialog(dialogRef, true, onClose);

  const { pattern } = breakout;
  const handle = formatTrendHandle(
    breakout.platform,
    breakout.account.canonicalHandle,
    breakout.account.displayName,
  );
  const badge = formatBreakoutBadge(breakout);
  const scopeLabel = trendSourceScopeLabel(
    breakout.sourceScope,
    breakout.platform,
  );
  const metrics = formatPostMetrics(breakout);
  const safeUrl = safeExternalUrl(breakout.postUrl);

  return (
    <dialog
      ref={dialogRef}
      className="trend-sheet"
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div className="trend-sheet-head">
        <div className="trend-card-author">
          <ChannelIcon channel={breakout.platform} size={16} />
          <b className="trend-handle">{handle}</b>
          <span className="note num">· {shortDay(breakout.publishedAt)}</span>
          {scopeLabel ? <span className="note">· {scopeLabel}</span> : null}
        </div>
        <span className="trend-multiplier num">
          <Flame size={12} aria-hidden="true" />
          {badge}
        </span>
        <button
          type="button"
          className="sheet-close"
          aria-label="Close"
          onClick={onClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <h1 id={titleId} className="trend-sheet-title">
        {pattern
          ? pattern.patternTitle
          : `${trendPlatformLabel(breakout.platform)} breakout post`}
      </h1>

      <div className="trend-sheet-body">
        {pattern ? (
          <p className="trend-pattern-meta">
            <span>{trendFormatLabel(pattern.formatArchetype)}</span>
            <span className="muted" aria-hidden="true">
              {" "}
              ·{" "}
            </span>
            <span>{trendHookLabel(pattern.hookType)}</span>
            {metrics.length > 0 ? (
              <>
                <span className="muted" aria-hidden="true">
                  {" "}
                  ·{" "}
                </span>
                <span className="note num">{metrics.join(" · ")}</span>
              </>
            ) : null}
          </p>
        ) : metrics.length > 0 ? (
          <p className="note num">{metrics.join(" · ")}</p>
        ) : null}

        <div className="trend-block">
          <span className="label">Opening hook</span>
          <blockquote className="trend-quote">
            {pattern
              ? pattern.hookTemplate
              : (breakout.caption ?? "Open the original post to read it.")}
          </blockquote>
        </div>

        {pattern?.whyItWorked ? (
          <div className="trend-block">
            <span className="label">Why it worked</span>
            <p className="muted">{pattern.whyItWorked}</p>
          </div>
        ) : null}

        {pattern && pattern.structureSteps.length > 0 ? (
          <div className="trend-block">
            <span className="label">How it unfolds</span>
            <ol className="trend-steps">
              {pattern.structureSteps.map((step, index) => (
                <li key={`${index}:${step}`}>{step}</li>
              ))}
            </ol>
          </div>
        ) : null}

        {pattern?.visualMechanics ? (
          <div className="trend-block">
            <span className="label">What&apos;s on screen</span>
            <p>{pattern.visualMechanics}</p>
          </div>
        ) : null}

        {pattern?.ctaMechanism ? (
          <div className="trend-block">
            <span className="label">Closing prompt</span>
            <p>{pattern.ctaMechanism}</p>
          </div>
        ) : null}

        {loading ? (
          <p className="note" role="status">
            Loading full post and transcript…
          </p>
        ) : null}

        {error ? (
          <div className="trend-block">
            <p className="alert" role="alert">
              {error}
            </p>
            <div>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={loading}
                onClick={onRetry}
              >
                Try again
              </button>
            </div>
          </div>
        ) : null}

        {detail?.caption ? (
          <div className="trend-block">
            <span className="label">Original caption</span>
            <p className="note trend-copy">{detail.caption}</p>
          </div>
        ) : null}

        {detail?.transcript ? (
          <div className="trend-block">
            <span className="label">Transcript</span>
            <p className="note trend-copy">{detail.transcript}</p>
          </div>
        ) : null}
      </div>

      <footer className="trend-sheet-foot">
        <button
          type="button"
          className="button button-small"
          onClick={() =>
            compose(buildAdaptWithCusoPrompt(breakout, businessName))
          }
        >
          Adapt with {AGENT_NAME}
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={() =>
            compose(buildUseTrendInStrategyPrompt(breakout, businessName))
          }
        >
          Use in next month&apos;s strategy
        </button>
        {safeUrl ? (
          <a
            className="trend-ext-link"
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Original post
            <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        ) : null}
      </footer>
    </dialog>
  );
}

interface WatchlistPanelProps {
  loaded: boolean;
  sources: readonly ProjectTrendSource[];
  maxSources: number;
  remainingSlots: number;
  loadError: string | null;
  discovering: boolean;
  handleInputRef: React.RefObject<HTMLInputElement | null>;
  onDiscover: () => void;
  onReload: () => void;
  addSource: TrendActions["addSource"];
  removeSource: TrendActions["removeSource"];
}

function WatchlistPanel({
  loaded,
  sources,
  maxSources,
  remainingSlots,
  loadError,
  discovering,
  handleInputRef,
  onDiscover,
  onReload,
  addSource,
  removeSource,
}: WatchlistPanelProps) {
  const formId = useId();
  const [platform, setPlatform] = useState<TrendPlatform>("tiktok");
  const [handle, setHandle] = useState("");
  const [role, setRole] = useState<TrendRole>("CATEGORY_CREATOR");
  const [adding, setAdding] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const addingRef = useRef(false);
  const removingRef = useRef(false);

  const full = remainingSlots <= 0 || sources.length >= maxSources;

  async function handleAddSource() {
    if (addingRef.current || adding || full || remainingSlots <= 0) return;
    const trimmed = handle.trim();
    if (!trimmed) {
      setFormError("Enter a handle or profile link first.");
      return;
    }
    addingRef.current = true;
    setAdding(true);
    setFormError(null);
    try {
      const result = await addSource({
        platform,
        handle: trimmed,
        role,
      });
      if (result.error) {
        setFormError(result.error);
        return;
      }
      setHandle("");
      onReload();
    } catch {
      setFormError("Could not add that account right now. Try again.");
    } finally {
      addingRef.current = false;
      setAdding(false);
    }
  }

  async function handleRemoveSource(sourceId: string) {
    if (removingRef.current || removingId !== null) return;
    removingRef.current = true;
    setRemovingId(sourceId);
    setRemoveError(null);
    try {
      const result = await removeSource(sourceId);
      if (result.error) {
        setRemoveError(result.error);
      } else {
        onReload();
      }
    } catch {
      setRemoveError("Could not remove that account right now. Try again.");
    } finally {
      removingRef.current = false;
      setRemovingId(null);
    }
  }

  return (
    <section className="card trend-watchlist-card">
      <div className="trend-watchlist-head">
        <div className="trend-watchlist-title">
          <h2>Watched accounts</h2>
          {loaded ? (
            <span className="note num">
              {sources.length} / {maxSources} watched accounts ·{" "}
              {remainingSlots} {remainingSlots === 1 ? "slot" : "slots"} left
            </span>
          ) : null}
        </div>
        {loaded && !full ? (
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={discovering}
            onClick={onDiscover}
          >
            <Search size={14} aria-hidden="true" />
            {discovering ? "Finding…" : "Find accounts for my market"}
          </button>
        ) : null}
      </div>

      <p className="muted">
        Global formats update automatically across every network, and{" "}
        {AGENT_NAME} picks competitors and category creators in your market. Add
        any handle below to track it directly.
      </p>

      {loadError ? (
        <div className="trend-block">
          <p className="alert" role="alert">
            {loadError}
          </p>
          <div>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={onReload}
            >
              Try again
            </button>
          </div>
        </div>
      ) : null}

      {loaded && full ? (
        <p className="note">
          Watchlist limit reached ({maxSources} / {maxSources} watched
          accounts). Remove one before adding another.
        </p>
      ) : null}

      {loaded ? (
        <form className="trend-form" action={handleAddSource}>
          <div className="field">
            <label htmlFor={`${formId}-platform`}>Network</label>
            <select
              id={`${formId}-platform`}
              value={platform}
              disabled={full}
              onChange={(event) => {
                const next = TREND_PLATFORMS.find(
                  (key) => key === event.target.value,
                );
                if (next) setPlatform(next);
              }}
            >
              {TREND_PLATFORMS.map((key) => (
                <option key={key} value={key}>
                  {trendPlatformLabel(key)}
                </option>
              ))}
            </select>
          </div>

          <div className="field trend-form-handle">
            <label htmlFor={`${formId}-handle`}>Handle or profile link</label>
            <input
              ref={handleInputRef}
              id={`${formId}-handle`}
              value={handle}
              placeholder={trendPlatformPlaceholder(platform)}
              disabled={full}
              required
              maxLength={240}
              autoCapitalize="none"
              autoCorrect="off"
              onChange={(event) => setHandle(event.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor={`${formId}-role`}>Kind</label>
            <select
              id={`${formId}-role`}
              value={role}
              disabled={full}
              onChange={(event) => {
                const next = TREND_ROLES.find(
                  (key) => key === event.target.value,
                );
                if (next) setRole(next);
              }}
            >
              {TREND_ROLES.map((key) => (
                <option key={key} value={key}>
                  {trendRoleLabel(key)}
                </option>
              ))}
            </select>
          </div>

          <div className="trend-form-submit">
            {full ? (
              <button type="submit" className="button button-small" disabled>
                Watchlist full ({maxSources}/{maxSources})
              </button>
            ) : (
              <SubmitButton className="button button-small">
                <Plus size={14} aria-hidden="true" />
                Add
              </SubmitButton>
            )}
          </div>

          {formError ? (
            <p className="alert trend-form-error" role="alert">
              {formError}
            </p>
          ) : null}
        </form>
      ) : null}

      {removeError ? (
        <p className="alert" role="alert">
          {removeError}
        </p>
      ) : null}

      {sources.length === 0 && !loadError ? (
        <p className="muted trend-watchlist-empty">
          {discovering
            ? `${AGENT_NAME} is finding accounts in your market now.`
            : "No accounts watched yet. Find accounts for your market or add a handle above."}
        </p>
      ) : sources.length > 0 ? (
        <ul className="list trend-source-list">
          {sources.map((source) => {
            const { account } = source;
            const displayHandle = formatTrendHandle(
              account.platform,
              account.canonicalHandle,
              account.displayName,
            );
            const profileUrl = safeExternalUrl(account.profileUrl);
            const tone = accountStatusTone(account.status);
            const metaBits = [
              trendPlatformLabel(account.platform),
              trendRoleLabel(source.role),
              account.followerCount !== null && account.followerCount > 0
                ? `${formatCompactNumber(account.followerCount)} followers`
                : null,
              account.lastPolledAt
                ? `checked ${shortDay(account.lastPolledAt)}`
                : "not checked yet",
            ].filter(Boolean);

            return (
              <li key={source.id} className="li trend-source-row">
                <span className="trend-source-icon" aria-hidden="true">
                  <ChannelIcon channel={account.platform} size={16} />
                </span>
                <div className="grow trend-source-main">
                  <div className="trend-source-top">
                    {profileUrl ? (
                      <a
                        className="trend-source-link"
                        href={profileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <b>{displayHandle}</b>
                        <ArrowUpRight size={12} aria-hidden="true" />
                      </a>
                    ) : (
                      <b>{displayHandle}</b>
                    )}
                  </div>
                  <span className="note num">{metaBits.join(" · ")}</span>
                </div>
                <div className="trend-source-aside">
                  <span className="state">
                    {tone ? (
                      <StatusDisc status={tone} decorative />
                    ) : (
                      <span className="dot" aria-hidden="true" />
                    )}
                    {trendStatusLabel(account.status)}
                  </span>
                  <button
                    type="button"
                    className="button button-ghost button-small"
                    aria-label={`Remove ${displayHandle}`}
                    disabled={removingId !== null}
                    onClick={() => handleRemoveSource(source.id)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    {removingId === source.id ? "Removing…" : "Remove"}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
