import type {
  ProjectTrendAccount,
  ProjectTrendBreakout,
  ProjectTrendBreakoutsResponse,
  ProjectTrendDiscoverResponse,
  ProjectTrendPattern,
  ProjectTrendPostDetail,
  ProjectTrendRefreshResponse,
  ProjectTrendRisingFormat,
  ProjectTrendSource,
  ProjectTrendSourceCreate,
  ProjectTrendWatchlist,
} from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { AGENT_NAME } from "./agent";

export type TrendPlatform = ProjectTrendAccount["platform"];
export type TrendRole = ProjectTrendSource["role"];
export type TrendAccountStatus = ProjectTrendAccount["status"];
export type TrendHookType = ProjectTrendPattern["hookType"];
export type TrendFormatArchetype = ProjectTrendPattern["formatArchetype"];
export type TrendWindowDays = 7 | 14 | 30;
export type TrendScopeFilter = "all" | "global" | "market";

export const GLOBAL_TREND_NICHE_KEY = "global_platform";

export const TREND_SCOPES: readonly {
  readonly key: TrendScopeFilter;
  readonly label: string;
}[] = [
  { key: "all", label: "All trends" },
  { key: "global", label: "Across networks" },
  { key: "market", label: "In your market" },
] as const;

export const MAX_TREND_SOURCES = 15;

export const TREND_PLATFORMS: readonly TrendPlatform[] = [
  "tiktok",
  "instagram",
  "x",
  "linkedin",
  "youtube",
  "facebook",
  "meta_ads",
] as const;

export const TREND_WINDOWS: readonly TrendWindowDays[] = [7, 14, 30] as const;

export const TREND_ROLES: readonly TrendRole[] = [
  "CATEGORY_CREATOR",
  "COMPETITOR",
  "NICHE_SEED",
] as const;

const PLATFORM_LABELS: Record<TrendPlatform, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  x: "X",
  linkedin: "LinkedIn",
  youtube: "YouTube",
  facebook: "Facebook",
  meta_ads: "Meta Ads",
};

const PLATFORM_PLACEHOLDERS: Record<TrendPlatform, string> = {
  tiktok: "@creator or tiktok.com/@creator",
  instagram: "@account or instagram.com/account",
  x: "@handle or x.com/handle",
  linkedin: "company-slug or linkedin.com/company/slug",
  youtube: "@channel or youtube.com/@channel",
  facebook: "page-name or facebook.com/page-name",
  meta_ads: "Advertiser name or Meta Ad Library link",
};

const ROLE_LABELS: Record<TrendRole, string> = {
  COMPETITOR: "Competitor",
  CATEGORY_CREATOR: "Category creator",
  NICHE_SEED: "Curated",
};

const STATUS_LABELS: Record<TrendAccountStatus, string> = {
  ACTIVE: "Active",
  NOT_FOUND: "Not found",
  PRIVATE: "Private",
  PAUSED: "Paused",
};

const HOOK_LABELS: Record<TrendHookType, string> = {
  contrarian_claim: "Contrarian take",
  curiosity_gap: "Open question",
  numbered_list: "Numbered list",
  before_after: "Before and after",
  problem_agitate: "Pain point first",
  direct_demo: "Direct demo",
  pov_story: "First-person story",
  social_proof: "Customer proof",
  myth_bust: "Myth bust",
  how_to_outcome: "How-to result",
  comparison_vs: "Side-by-side compare",
  question_challenge: "Direct challenge",
  data_surprise: "Surprising number",
  behind_the_scenes: "Behind the scenes",
  other: "Other opening",
};

const FORMAT_LABELS: Record<TrendFormatArchetype, string> = {
  talking_head: "Talking to camera",
  screen_demo: "Screen walkthrough",
  split_screen: "Split screen",
  b_roll_voiceover: "Voiceover with clips",
  text_on_video: "Text over video",
  carousel_breakdown: "Slide breakdown",
  annotated_screenshot: "Marked-up screenshot",
  single_image_statement: "Bold single image",
  long_text_story: "Long text story",
  thread_playbook: "Step-by-step thread",
  podcast_clip: "Podcast clip",
  skit_dialogue: "Short skit",
  ugc_testimonial: "Customer story video",
  side_by_side_ad: "Side-by-side ad",
  other: "Other format",
};

const COMPACT = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

export interface TrendBreakoutFilters {
  platform?: TrendPlatform;
  windowDays?: TrendWindowDays;
  scope?: TrendScopeFilter;
}

export interface TrendWatchlistResult {
  watchlist: ProjectTrendWatchlist | null;
  error: string | null;
}

export interface TrendAddSourceResult {
  source: ProjectTrendSource | null;
  error: string | null;
}

export interface TrendRemoveSourceResult {
  removedId: string | null;
  error: string | null;
}

export interface TrendBreakoutsResult {
  data: ProjectTrendBreakoutsResponse | null;
  error: string | null;
}

export interface TrendPostDetailResult {
  post: ProjectTrendPostDetail | null;
  error: string | null;
}

export interface TrendDiscoverOptions {
  onlyIfNeverSeeded?: boolean;
}

export interface TrendDiscoverResult {
  result: ProjectTrendDiscoverResponse | null;
  error: string | null;
}

export interface TrendRefreshResult {
  summary: ProjectTrendRefreshResponse | null;
  error: string | null;
}

export interface TrendActions {
  loadWatchlist: () => Promise<TrendWatchlistResult>;
  discoverSources: (
    options?: TrendDiscoverOptions,
  ) => Promise<TrendDiscoverResult>;
  addSource: (input: ProjectTrendSourceCreate) => Promise<TrendAddSourceResult>;
  removeSource: (sourceId: string) => Promise<TrendRemoveSourceResult>;
  loadBreakouts: (
    filters: TrendBreakoutFilters,
  ) => Promise<TrendBreakoutsResult>;
  loadPost: (postId: string) => Promise<TrendPostDetailResult>;
  refresh: () => Promise<TrendRefreshResult>;
}

export function trendPlatformLabel(platform: TrendPlatform): string {
  return PLATFORM_LABELS[platform];
}

export function trendPlatformPlaceholder(platform: TrendPlatform): string {
  return PLATFORM_PLACEHOLDERS[platform];
}

export function trendRoleLabel(role: TrendRole): string {
  return ROLE_LABELS[role];
}

export function trendStatusLabel(status: TrendAccountStatus): string {
  return STATUS_LABELS[status];
}

export function trendHookLabel(hookType: TrendHookType): string {
  return HOOK_LABELS[hookType];
}

export function trendFormatLabel(format: TrendFormatArchetype): string {
  return FORMAT_LABELS[format];
}

export function trendSourceScopeLabel(
  scope: ProjectTrendBreakout["sourceScope"],
  platform: TrendPlatform,
): string | null {
  if (scope === "global_platform") {
    return `Across ${trendPlatformLabel(platform)}`;
  }
  if (scope === "niche_peer") {
    return "In your market";
  }
  return null;
}

export function trendRisingScopeLabel(nicheKey: string): string {
  return nicheKey === GLOBAL_TREND_NICHE_KEY
    ? "Across networks"
    : "In your market";
}

export function trendMomentumLabel(
  status: ProjectTrendRisingFormat["trendStatus"],
  velocity: number,
): string {
  if (status === "rising") {
    return Number.isFinite(velocity) && velocity >= 1.5
      ? `Rising ${velocity.toFixed(1)}x`
      : "Rising fast";
  }
  if (status === "emerging") return "Newly emerging";
  return "Steady";
}

export function formatTrendHandle(
  platform: TrendPlatform,
  canonicalHandle: string,
  displayName?: string | null,
): string {
  const cleaned = canonicalHandle.trim();
  if (platform === "meta_ads") {
    return displayName?.trim() || cleaned;
  }
  if (cleaned.startsWith("@") || cleaned.includes("://")) return cleaned;
  return `@${cleaned}`;
}

export function formatCompactNumber(value: number): string {
  return COMPACT.format(value);
}

export function formatBreakoutBadge(breakout: ProjectTrendBreakout): string {
  if (
    breakout.platform === "meta_ads" &&
    breakout.adActiveDays !== null &&
    breakout.adActiveDays > 0
  ) {
    return `${Math.round(breakout.adActiveDays)}d active ad`;
  }
  if (breakout.primaryMultiple !== null && breakout.primaryMultiple > 0) {
    return `${breakout.primaryMultiple.toFixed(1)}x usual`;
  }
  if (breakout.breakoutScore !== null && breakout.breakoutScore > 0) {
    return `${breakout.breakoutScore.toFixed(1)}x score`;
  }
  return "Breakout";
}

export function formatPostMetrics(breakout: ProjectTrendBreakout): string[] {
  const parts: string[] = [];
  if (breakout.platform === "meta_ads") {
    if (breakout.adActiveDays !== null && breakout.adActiveDays > 0) {
      const days = Math.round(breakout.adActiveDays);
      parts.push(`${days} ${days === 1 ? "day" : "days"} running`);
    }
    if (breakout.adEuReach !== null && breakout.adEuReach > 0) {
      parts.push(`${formatCompactNumber(breakout.adEuReach)} people reached`);
    }
    return parts;
  }
  if (breakout.views !== null && breakout.views > 0) {
    parts.push(`${formatCompactNumber(breakout.views)} views`);
  }
  if (breakout.likes !== null && breakout.likes > 0) {
    parts.push(`${formatCompactNumber(breakout.likes)} likes`);
  }
  if (breakout.comments !== null && breakout.comments > 0) {
    parts.push(`${formatCompactNumber(breakout.comments)} comments`);
  }
  if (breakout.shares !== null && breakout.shares > 0) {
    parts.push(`${formatCompactNumber(breakout.shares)} shares`);
  }
  if (breakout.saves !== null && breakout.saves > 0) {
    parts.push(`${formatCompactNumber(breakout.saves)} saves`);
  }
  return parts;
}

export function safeExternalUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function countWord(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n.toLocaleString("en-US")} ${many}`;
}

export function formatRefreshSummary(
  summary: ProjectTrendRefreshResponse,
): string {
  if (summary.polled === 0 && summary.skippedCooldown > 0) {
    return `All ${countWord(summary.skippedCooldown, "watched account", "watched accounts")} were checked recently. Try again later.`;
  }
  if (summary.polled === 0 && summary.skippedNotConfigured > 0) {
    return "No accounts could be checked right now because the data feed is not turned on yet.";
  }
  if (summary.polled === 0) {
    return "No watched accounts needed a fresh check right now.";
  }
  const bits: string[] = [
    `Checked ${countWord(summary.polled, "account", "accounts")}`,
  ];
  if (summary.breakoutsDetected > 0) {
    bits.push(
      `found ${countWord(summary.breakoutsDetected, "breakout post", "breakout posts")}`,
    );
  } else {
    bits.push("no new breakout posts yet");
  }
  const tail =
    summary.skippedCooldown > 0
      ? ` (${countWord(summary.skippedCooldown, "account", "accounts")} skipped on cooldown)`
      : "";
  return `${bits.join(", ")}${tail}.`;
}

export const MAX_ADAPT_PROMPT_CHARS = 1_500;

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    out += code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? " " : value[i];
  }
  return out;
}

function cleanPromptText(
  value: string | null | undefined,
  maxChars: number,
): string {
  if (!value) return "";
  const cleaned = stripControlChars(value).replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxChars) return cleaned;
  if (maxChars <= 3) return cleaned.slice(0, maxChars);
  return `${cleaned.slice(0, maxChars - 3).trimEnd()}...`;
}

function buildBreakoutPrompt(
  breakout: ProjectTrendBreakout,
  businessName: string | null | undefined,
  headerFor: (ctx: {
    platform: string;
    handle: string;
    badge: string;
    brand: string;
  }) => string,
  closingFor: (ctx: {
    platform: string;
    postId: string;
    brand: string;
  }) => string,
): string {
  const platform = trendPlatformLabel(breakout.platform);
  const handle =
    cleanPromptText(
      formatTrendHandle(
        breakout.platform,
        breakout.account.canonicalHandle,
        breakout.account.displayName,
      ),
      80,
    ) || "a watched account";
  const badge = cleanPromptText(formatBreakoutBadge(breakout), 40);
  const brand = cleanPromptText(businessName, 80) || "our business";
  const postId = cleanPromptText(breakout.id, 64);
  const pattern = breakout.pattern;

  const header = headerFor({ platform, handle, badge, brand });
  const closing = closingFor({ platform, postId, brand });

  const details: string[] = [];
  if (pattern) {
    const title = cleanPromptText(pattern.patternTitle, 140);
    if (title) details.push(`Pattern: ${title}`);
    details.push(
      `Format: ${trendFormatLabel(pattern.formatArchetype)} (${trendHookLabel(pattern.hookType)})`,
    );
    const hook = cleanPromptText(pattern.hookTemplate, 180);
    if (hook) details.push(`Opening hook: ${hook}`);
    const steps = pattern.structureSteps
      .slice(0, 5)
      .map((step) => cleanPromptText(step, 100))
      .filter(Boolean);
    if (steps.length > 0) {
      details.push(`Steps: ${cleanPromptText(steps.join(" -> "), 300)}`);
    }
    const visuals = cleanPromptText(pattern.visualMechanics, 180);
    if (visuals) details.push(`Visuals: ${visuals}`);
    const cta = cleanPromptText(pattern.ctaMechanism, 140);
    if (cta) details.push(`Closing prompt: ${cta}`);
    const why = cleanPromptText(pattern.whyItWorked, 200);
    if (why) details.push(`Why it worked: ${why}`);
  }

  const lines: string[] = [header];
  let budget = MAX_ADAPT_PROMPT_CHARS - header.length - closing.length - 2;
  for (const line of details) {
    const needed = line.length + 1;
    if (needed <= budget) {
      lines.push(line);
      budget -= needed;
    } else if (budget > 24) {
      lines.push(cleanPromptText(line, budget - 1));
      break;
    } else {
      break;
    }
  }
  lines.push(closing);

  const joined = lines.join("\n");
  return joined.length <= MAX_ADAPT_PROMPT_CHARS
    ? joined
    : cleanPromptText(joined, MAX_ADAPT_PROMPT_CHARS);
}

/**
 * Plain-English chat prompt asking Cuso to adapt a breakout post's repeatable
 * structure for the owner's brand without copying wording or claims.
 *
 * Raw third-party captions are never pasted into the owner's untainted prompt;
 * Cuso inspects raw post text via Core's `read_trend_post` web-taint boundary
 * using the included reference post ID when needed.
 */
export function buildAdaptWithCusoPrompt(
  breakout: ProjectTrendBreakout,
  businessName?: string | null,
): string {
  return buildBreakoutPrompt(
    breakout,
    businessName,
    ({ platform, handle, badge, brand }) =>
      `Adapt this ${platform} breakout pattern from ${handle} (${badge}) for ${brand}:`,
    ({ platform, postId, brand }) =>
      `Reference post ID: ${postId}. Write 2 original ${platform} drafts for ${brand} using our own voice, facts and proof. Keep the repeatable structure and rhythm, and never copy their wording or claims.`,
  );
}

/**
 * Plain-English chat prompt asking Cuso to fold a proven breakout format
 * into the next monthly strategy as a repeatable series.
 */
export function buildUseTrendInStrategyPrompt(
  breakout: ProjectTrendBreakout,
  businessName?: string | null,
): string {
  return buildBreakoutPrompt(
    breakout,
    businessName,
    ({ platform, handle, badge, brand }) =>
      `Use this ${platform} breakout format from ${handle} (${badge}) in ${brand}'s next strategy:`,
    ({ platform, postId, brand }) =>
      `Reference post ID: ${postId}. Work this format into ${brand}'s next monthly strategy as a repeatable ${platform} series using our own voice, facts and proof, never copying their wording or claims.`,
  );
}

export type TrendApiAction =
  | "watchlist"
  | "discover"
  | "breakouts"
  | "add"
  | "remove"
  | "refresh"
  | "post";

const ACTION_FALLBACKS: Record<TrendApiAction, string> = {
  watchlist: "Could not load your watched accounts. Try again.",
  discover: "Could not find accounts for your market right now. Try again.",
  breakouts: "Could not load what's working right now. Try again.",
  add: "Could not add that account right now. Try again.",
  remove: "Could not remove that account right now. Try again.",
  refresh: "Could not refresh your watchlist right now. Try again.",
  post: "Could not load the full post details. Try again.",
};

function readErrorMeta(error: unknown): { kind?: string; message?: string } {
  if (!error || typeof error !== "object") return {};
  const kind =
    "kind" in error && typeof error.kind === "string" ? error.kind : undefined;
  const message =
    "message" in error && typeof error.message === "string"
      ? error.message
      : undefined;
  return { kind, message };
}

/**
 * Turns Core HTTP status codes and error envelopes into short, plain-English
 * messages for CMO owners without naming internal services or Sokosumi.
 */
export function describeTrendApiError(
  action: TrendApiAction,
  status: number | undefined,
  error: unknown,
): string {
  const { kind, message = "" } = readErrorMeta(error);

  if (
    kind === CORE_API_ERROR_KINDS.MAINNET_ONLY_FEATURE ||
    (status === 422 && /mainnet|preprod/i.test(message))
  ) {
    return "What's working is only available on the live network, not on Preprod.";
  }

  if (
    kind === CORE_API_ERROR_KINDS.CMO_PROJECT_READ_ONLY ||
    (status === 409 && /read-only|cmo project/i.test(message))
  ) {
    if (action === "refresh") {
      return `Live refresh is turned off for this account right now. ${AGENT_NAME} still checks watched accounts on his regular schedule.`;
    }
    return `Watchlist edits are turned off for this account right now. Ask ${AGENT_NAME} in chat if you want him to study an account.`;
  }

  if (status === 409) {
    if (/15|limit|cap|maximum/i.test(message) || action === "add") {
      return `You already watch ${MAX_TREND_SOURCES} accounts, which is the limit. Remove one before adding another.`;
    }
    return "That change could not be saved right now. Reload and try again.";
  }

  if (status === 422) {
    if (action === "add") {
      return "Enter a valid handle or profile link for the chosen network and try again.";
    }
    return "Those filters could not be used. Reset them and try again.";
  }

  if (status === 404) {
    if (action === "post") return "This post is no longer available.";
    if (action === "remove") {
      return "That account is already off your watchlist.";
    }
    return "Could not find trend data for this account.";
  }

  if (status === 401 || status === 403) {
    return "You don't have access to trend data for this account. Sign in again or ask an admin.";
  }

  if (status === 429) {
    return "Too many checks right now. Wait a moment and try again.";
  }

  return ACTION_FALLBACKS[action];
}
