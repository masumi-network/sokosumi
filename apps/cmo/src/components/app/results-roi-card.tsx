"use client";

import type { CmoResults } from "@sokosumi/core-client";
import { type ReactNode, useCallback, useState, useTransition } from "react";
import { useLoaded } from "../../hooks/effects/use-loaded";
import { channelLabel, placementLabel } from "../../lib/calendar";
import { ChannelIcon } from "../channel-icon";
import { ResultsTrendChart } from "./results-trend-chart";
import { SearchOutcomes } from "./seo-brief";

const INT = new Intl.NumberFormat("en-GB");

function formatCount(value: number): string {
  return INT.format(Math.round(value));
}

function formatSignedDelta(delta: number): string {
  const sign = delta > 0 ? "+" : "";
  return `${sign}${formatCount(delta)}`;
}

function deltaLabel(current: number, previous: number | null): string | null {
  if (previous === null) return null;
  const diff = current - previous;
  if (diff === 0) return "Same as previous 28 days";
  const sign = diff > 0 ? "+" : "";
  if (previous > 0) {
    const pct = Math.round((diff / previous) * 100);
    return `${sign}${formatCount(diff)} (${sign}${pct}%) vs previous 28 days`;
  }
  return `${sign}${formatCount(diff)} vs previous 28 days`;
}

function seriesHasData(series: CmoResults["series"]): boolean {
  if (!series || series.length === 0) return false;
  return series.some(
    (point) =>
      point.views !== null ||
      point.reactions !== null ||
      point.clicks !== null ||
      point.followers !== null,
  );
}

function hasMeasuredResults(results: CmoResults | null): results is CmoResults {
  if (!results) return false;
  if (results.social.measuredPosts > 0) return true;
  if (
    results.search &&
    (results.search.clicks > 0 || results.search.views > 0)
  ) {
    return true;
  }
  if (results.followers && results.followers.current !== null) return true;
  if (seriesHasData(results.series)) return true;
  return false;
}

interface ResultsRoiCardProps {
  projectId: string;
  trackingConnected?: boolean;
  loadResults?: (days?: 30 | 90) => Promise<CmoResults | null>;
  /** Rendered when no 28-day social or search numbers exist yet. */
  fallback: ReactNode;
}

/**
 * 28-day results summary + 30/90-day before/after trend chart on Results:
 * real social views, reactions, followers, Google Search clicks and views,
 * per-network totals, and top posts.
 */
export function ResultsRoiCard({
  projectId,
  trackingConnected,
  loadResults,
  fallback,
}: ResultsRoiCardProps) {
  const initialLoader = useCallback(
    () => (loadResults ? loadResults(90) : Promise.resolve(null)),
    [loadResults],
  );
  const {
    value: initialResults,
    loading,
    failed,
  } = useLoaded(loadResults ? initialLoader : null, {
    resetKey: projectId,
    resetOnChange: true,
  });
  const [rangeOverride, setRangeOverride] = useState<{
    projectId: string;
    days: 30 | 90;
    results: CmoResults;
  } | null>(null);
  const [loadingRange, startRange] = useTransition();

  const [failedRange, setFailedRange] = useState<30 | 90 | null>(null);
  const activeRangeDays: 30 | 90 =
    rangeOverride?.projectId === projectId ? rangeOverride.days : 90;
  const results =
    rangeOverride?.projectId === projectId
      ? rangeOverride.results
      : initialResults;

  function handleRangeChange(days: 30 | 90) {
    if (!loadResults) return;
    setFailedRange(null);
    startRange(async () => {
      try {
        const next = await loadResults(days);
        if (next) {
          setRangeOverride({ projectId, days, results: next });
          return;
        }
      } catch {
        // Keep current results visible if range switch fails transiently.
      }
      setFailedRange(days);
    });
  }

  if (loading) {
    return (
      <section className="card" aria-busy="true">
        <h3>Your last 28 days</h3>
        <p className="muted">Loading your views and clicks…</p>
      </section>
    );
  }

  if (failed) {
    return (
      <section className="card">
        <h3>Your last 28 days</h3>
        <p className="muted" role="alert">
          Could not load your 28-day numbers right now. Refresh to try again.
        </p>
      </section>
    );
  }

  const trackingNote =
    trackingConnected === false ? (
      <p className="note">
        Signup and sales tracking is not connected. Connect Google Analytics
        under Your numbers.
      </p>
    ) : null;
  const picker =
    loadResults && results ? (
      <div className="trend-controls">
        <div className="trend-chips" role="group" aria-label="Time range">
          <span className="note">Trend</span>
          {([30, 90] as const).map((days) => (
            <button
              key={days}
              type="button"
              className="chip num"
              aria-pressed={activeRangeDays === days}
              disabled={loadingRange}
              onClick={() => {
                handleRangeChange(days);
              }}
            >
              {days}d
            </button>
          ))}
        </div>
        {failedRange ? (
          <div role="alert">
            Couldn’t load the {failedRange}-day trend. Still showing the{" "}
            {activeRangeDays}-day trend.{" "}
            <button
              type="button"
              className="button button-small button-secondary"
              onClick={() => handleRangeChange(failedRange)}
            >
              Try again
            </button>
          </div>
        ) : null}
      </div>
    ) : null;
  const changes = <SearchOutcomes outcomes={results?.seoOutcomes} />;
  if (!hasMeasuredResults(results)) {
    return (
      <>
        {changes}
        {picker}
        {rangeOverride?.projectId === projectId ? (
          <p className="note">No results in the last {activeRangeDays} days.</p>
        ) : (
          fallback
        )}
        {trackingNote}
      </>
    );
  }

  const { social, search, followers, series, cmoStartedAt, beforeAfter } =
    results;
  const searchDelta = search
    ? deltaLabel(search.clicks, search.previousClicks)
    : null;
  const showChart = seriesHasData(series);

  return (
    <section className="card">
      <h3>Your last {results.windowDays} days</h3>
      <p className="muted">
        Real numbers from your published posts and Google Search over the last{" "}
        {results.windowDays} days.
      </p>
      {trackingNote}
      {picker}
      {showChart && series ? (
        <ResultsTrendChart
          key={activeRangeDays}
          series={series}
          cmoStartedAt={cmoStartedAt ?? null}
          beforeAfter={beforeAfter ?? null}
          rangeDays={activeRangeDays}
          loadingRange={loadingRange}
        />
      ) : null}
      <div className="grid4">
        {followers && followers.current !== null ? (
          <div className="kpi">
            <span className="label">Followers</span>
            <span className="v num">{formatCount(followers.current)}</span>
            {followers.delta !== null ? (
              <span className="note num">
                {formatSignedDelta(followers.delta)}
                {followers.baseline ? " vs baseline" : " in window"}
              </span>
            ) : (
              <span className="note">Across connected accounts</span>
            )}
          </div>
        ) : null}
        {social.totalClicks !== null ? (
          <div className="kpi">
            <span className="label">Post clicks</span>
            <span className="v num">{formatCount(social.totalClicks)}</span>
            <span className="note">From networks that report clicks</span>
          </div>
        ) : null}
        {social.totalViews !== null ? (
          <div className="kpi">
            <span className="label">Post views</span>
            <span className="v num">{formatCount(social.totalViews)}</span>
            <span className="note num">From networks that report views</span>
          </div>
        ) : null}
        {social.totalReactions !== null ? (
          <div className="kpi">
            <span className="label">Reactions</span>
            <span className="v num">{formatCount(social.totalReactions)}</span>
            <span className="note">Likes, comments, shares and saves</span>
          </div>
        ) : null}
        {search ? (
          <>
            <div className="kpi">
              <span className="label">Google Search clicks</span>
              <span className="v num">{formatCount(search.clicks)}</span>
              {searchDelta ? (
                <span className="note num">{searchDelta}</span>
              ) : null}
            </div>
            <div className="kpi">
              <span className="label">Google Search views</span>
              <span className="v num">{formatCount(search.views)}</span>
            </div>
          </>
        ) : null}
      </div>

      {changes}
      {social.byNetwork.length > 0 ? (
        <div className="stack-sm">
          <span className="label">Posts by network</span>
          <ul className="list">
            {social.byNetwork.map((network) => (
              <li key={network.provider} className="li">
                <ChannelIcon channel={network.provider} size={16} />
                <span className="grow">
                  <b>{channelLabel(network.provider)}</b>
                  <span className="note num">
                    {" "}
                    · {network.publishedPosts}{" "}
                    {network.publishedPosts === 1 ? "post" : "posts"}
                  </span>
                </span>
                <span className="note num">
                  {[
                    network.clicks === null
                      ? null
                      : `${formatCount(network.clicks)} clicks`,
                    socialCounts(network),
                  ]
                    .filter(Boolean)
                    .join(" · ") || "Waiting for numbers"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {social.topPosts.length > 0 ? (
        <div className="stack-sm">
          <span className="label">Top posts</span>
          <span className="note">
            Sales, signups and enquiries come first, then clicks, reactions and
            views. Only reported numbers appear.
          </span>
          <PostList posts={social.topPosts} />
          {social.posts && social.posts.length > social.topPosts.length ? (
            <details>
              <summary>
                See the other {social.posts.length - social.topPosts.length}{" "}
                posts
              </summary>
              <PostList posts={social.posts.slice(social.topPosts.length)} />
            </details>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

type ResultPost = CmoResults["social"]["topPosts"][number];

function outcomes(
  post: Pick<
    ResultPost,
    | "revenue"
    | "currency"
    | "orders"
    | "qualifiedLeads"
    | "signups"
    | "leads"
    | "sessions"
  >,
) {
  return [
    post.revenue !== undefined && post.currency
      ? `${post.currency} ${INT.format(post.revenue)} in revenue`
      : null,
    post.orders !== undefined ? `${formatCount(post.orders)} orders` : null,
    post.qualifiedLeads !== undefined
      ? `${formatCount(post.qualifiedLeads)} qualified leads`
      : null,
    post.signups !== undefined ? `${formatCount(post.signups)} signups` : null,
    post.leads !== undefined ? `${formatCount(post.leads)} enquiries` : null,
    post.sessions !== undefined ? `${formatCount(post.sessions)} visits` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function socialCounts(post: Pick<ResultPost, "views" | "reactions">) {
  return [
    post.views === null ? null : `${formatCount(post.views)} views`,
    post.reactions === null ? null : `${formatCount(post.reactions)} reactions`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function PostList({ posts }: { posts: ResultPost[] }) {
  return (
    <ul className="list">
      {posts.map((post) => (
        <li key={post.id} className="li">
          <ChannelIcon channel={post.provider} size={16} />
          <div className="grow">
            <b>{post.title}</b>
            <div className="num">
              {[
                outcomes(post),
                post.clicks === null
                  ? "Clicks unavailable"
                  : `${formatCount(post.clicks)} clicks`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </div>
            <div className="note num">
              {new Date(post.publishedAt).toLocaleDateString("en-GB", {
                day: "numeric",
                month: "short",
              })}{" "}
              {socialCounts(post) && ` · ${socialCounts(post)}`}
            </div>
            {post.trackedLinks?.length ? (
              <details>
                <summary>Tracked links</summary>
                {post.trackedLinks.map((link) => (
                  <div className="post-text txt" key={link.utmContent}>
                    <b>{placementLabel(link.placement, post.provider)}</b>{" "}
                    {outcomes(link)}
                    <br />
                    {link.url}
                  </div>
                ))}
              </details>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}
