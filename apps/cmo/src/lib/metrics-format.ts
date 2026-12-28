import type { CmoPostMetrics } from "@sokosumi/core-client";

const INT = new Intl.NumberFormat("en-GB");

/** Compact count for tight labels and chart axes: 950 -> "950", 1420 -> "1.4K", 1200000 -> "1.2M". */
export function formatCompactCount(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1_000_000_000) {
    const scaled = Math.round((abs / 1_000_000_000) * 10) / 10;
    return `${sign}${Number.isInteger(scaled) ? scaled : scaled.toFixed(1)}B`;
  }
  if (abs >= 1_000_000) {
    const scaled = Math.round((abs / 1_000_000) * 10) / 10;
    return `${sign}${Number.isInteger(scaled) ? scaled : scaled.toFixed(1)}M`;
  }
  if (abs >= 1_000) {
    const scaled = Math.round((abs / 1_000) * 10) / 10;
    return `${sign}${Number.isInteger(scaled) ? scaled : scaled.toFixed(1)}K`;
  }
  return `${sign}${Math.round(abs)}`;
}

/** Exact integer count with thousands separators for KPIs and tooltips. */
export function formatExactCount(value: number): string {
  return INT.format(Math.round(value));
}

/** Single-line compact metrics summary for published Calendar cards; null when nothing is reported. */
export function postCardMetricsLine(
  metrics: CmoPostMetrics | undefined,
): string | null {
  if (!metrics) return null;
  const parts: string[] = [];
  if (metrics.views !== null) {
    parts.push(
      `${formatCompactCount(metrics.views)} ${metrics.views === 1 ? "view" : "views"}`,
    );
  }
  if (metrics.likes !== null) {
    parts.push(
      `${formatCompactCount(metrics.likes)} ${metrics.likes === 1 ? "like" : "likes"}`,
    );
  }
  if (metrics.clicks !== null) {
    parts.push(
      `${formatCompactCount(metrics.clicks)} ${metrics.clicks === 1 ? "click" : "clicks"}`,
    );
  }
  if (parts.length < 3 && metrics.comments !== null) {
    parts.push(
      `${formatCompactCount(metrics.comments)} ${metrics.comments === 1 ? "comment" : "comments"}`,
    );
  }
  if (parts.length < 3 && metrics.shares !== null) {
    parts.push(
      `${formatCompactCount(metrics.shares)} ${metrics.shares === 1 ? "share" : "shares"}`,
    );
  }
  if (parts.length < 3 && metrics.saves !== null) {
    parts.push(
      `${formatCompactCount(metrics.saves)} ${metrics.saves === 1 ? "save" : "saves"}`,
    );
  }
  return parts.length > 0 ? parts.slice(0, 3).join(" · ") : null;
}

/** Relative sync label ("Synced 3h ago", "Synced 15m ago", "Synced 2d ago"). */
export function formatRelativeSync(
  fetchedAt: Date | string | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!fetchedAt) return null;
  const date = fetchedAt instanceof Date ? fetchedAt : new Date(fetchedAt);
  if (!Number.isFinite(date.getTime())) return null;
  const diffMs = Math.max(0, now.getTime() - date.getTime());
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return "Synced just now";
  if (minutes < 60) return `Synced ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `Synced ${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `Synced ${days}d ago`;
}

/** Accepts only http(s) URLs for external "View live post" links. */
export function safeExternalHttpUrl(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}
