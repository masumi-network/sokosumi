"use client";

import type { CmoResults } from "@sokosumi/core-client";
import type { ReactNode } from "react";
import { useLoaded } from "../../hooks/effects/use-loaded";
import { channelLabel } from "../../lib/calendar";
import { ChannelIcon } from "../channel-icon";

const INT = new Intl.NumberFormat("en-GB");

function formatCount(value: number): string {
  return INT.format(Math.round(value));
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

function hasMeasuredResults(results: CmoResults | null): results is CmoResults {
  if (!results) return false;
  if (results.social.measuredPosts > 0) return true;
  if (
    results.search &&
    (results.search.clicks > 0 || results.search.views > 0)
  ) {
    return true;
  }
  return false;
}

interface ResultsRoiCardProps {
  projectId: string;
  loadResults?: () => Promise<CmoResults | null>;
  /** Rendered when no 28-day social or search numbers exist yet. */
  fallback: ReactNode;
}

/**
 * 28-day results summary on Results: real social views, reactions,
 * Google Search clicks and views, per-network totals, and top posts.
 * Shows a calm loading or error state rather than falsely claiming no numbers.
 */
export function ResultsRoiCard({
  projectId,
  loadResults,
  fallback,
}: ResultsRoiCardProps) {
  const {
    value: results,
    loading,
    failed,
  } = useLoaded(loadResults ?? null, {
    resetKey: projectId,
    resetOnChange: true,
  });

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

  if (!hasMeasuredResults(results)) {
    return <>{fallback}</>;
  }

  const { social, search } = results;
  const searchDelta = search
    ? deltaLabel(search.clicks, search.previousClicks)
    : null;

  return (
    <section className="card">
      <h3>Your last {results.windowDays} days</h3>
      <p className="muted">
        Real numbers from your published posts and Google Search over the last{" "}
        {results.windowDays} days.
      </p>
      <div className="grid4">
        {social.measuredPosts > 0 ? (
          <>
            <div className="kpi">
              <span className="label">Post views</span>
              <span className="v num">{formatCount(social.totalViews)}</span>
              <span className="note num">
                Across {social.measuredPosts}{" "}
                {social.measuredPosts === 1 ? "post" : "posts"}
              </span>
            </div>
            <div className="kpi">
              <span className="label">Reactions</span>
              <span className="v num">
                {formatCount(social.totalReactions)}
              </span>
              <span className="note">Likes, comments, shares and saves</span>
            </div>
          </>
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

      {social.byNetwork.length > 0 ? (
        <div className="stack-sm">
          <span className="label">Views by network</span>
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
                  {network.measuredPosts > 0
                    ? `${formatCount(network.views)} views · ${formatCount(network.reactions)} reactions`
                    : "Waiting for numbers"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {social.topPosts.length > 0 ? (
        <div className="stack-sm">
          <span className="label">Top posts</span>
          <ul className="list">
            {social.topPosts.map((post) => (
              <li key={post.id} className="li">
                <ChannelIcon channel={post.provider} size={16} />
                <span className="grow">
                  <b>{post.title}</b>
                  <br />
                  <span className="note num">
                    {new Date(post.publishedAt).toLocaleDateString("en-GB", {
                      day: "numeric",
                      month: "short",
                    })}
                  </span>
                </span>
                <span className="note num">
                  {formatCount(post.views)} views
                  {post.reactions > 0
                    ? ` · ${formatCount(post.reactions)} reactions`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
