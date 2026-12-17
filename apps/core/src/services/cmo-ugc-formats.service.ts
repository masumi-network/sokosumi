import { createHash } from "node:crypto";
import * as Sentry from "@sentry/node";
import { z } from "zod";
import { getEnv } from "@/config/env";
import prisma from "@/lib/db/prisma";
import { recordCoreWarning } from "@/lib/evlog";
import { readStudioBlobToken, studioPut } from "@/lib/image-studio/blob-store";
import { readStoredAssetBytes } from "@/services/image-studio-assets.service";

/**
 * Official UGC Formats MCP endpoint (Streamable HTTP, 18,469+ real TikTok and
 * Instagram UGC posts with views, saves, hooks, styles and timed transcripts).
 */
export const UGC_FORMATS_MCP_URL = "https://www.ugcformats.com/api/mcp";
export const UGC_FORMATS_OAUTH_TOKEN_URL =
  "https://clerk.ugcformats.com/oauth/token";
export const UGC_FORMATS_OAUTH_BLOB_PATH = "system/ugc-formats-oauth.json";
export const UGC_FORMATS_CACHE_BLOB_PREFIX = "system/ugc-formats-cache-v1/";
const UGC_FORMATS_REFRESH_LOCK_KEY = "ugc-formats-oauth-refresh";
const MCP_TIMEOUT_MS = 15_000;
const OAUTH_BLOB_READ_TIMEOUT_MS = 4_000;
const OAUTH_CLERK_REFRESH_TIMEOUT_MS = 10_000;
const OAUTH_BLOB_WRITE_TIMEOUT_MS = 6_000;
const PROACTIVE_REFRESH_BUFFER_MS = 15 * 60 * 1000;
const SEARCH_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const SEARCH_NEGATIVE_CACHE_TTL_MS = 60 * 60 * 1000;
const SEARCH_MEMORY_CACHE_MAX_ENTRIES = 64;
const SENTRY_EXPIRY_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;

let cachedAccessToken: string | null = null;
let cachedRefreshToken: string | null = null;
let cachedAccessTokenExpiresAtMs: number | null = null;
let loadedPersistedTokens = false;
let inFlightRefresh: Promise<RefreshResult> | null = null;
let lastExpiryAlertAtMs = 0;

type RefreshLockRunner = <T>(fn: () => Promise<T>) => Promise<T>;
let refreshLockOverride: RefreshLockRunner | null = null;

interface CachedSearchEntry {
  expiresAtMs: number;
  examples: UgcLiveExample[];
}
const searchMemoryCache = new Map<string, CachedSearchEntry>();

export function resetUgcFormatsAuthStateForTests(): void {
  cachedAccessToken = null;
  cachedRefreshToken = null;
  cachedAccessTokenExpiresAtMs = null;
  loadedPersistedTokens = false;
  inFlightRefresh = null;
  lastExpiryAlertAtMs = 0;
  refreshLockOverride = null;
  searchMemoryCache.clear();
}

export function setUgcFormatsRefreshLockForTests(
  runner: RefreshLockRunner | null,
): void {
  refreshLockOverride = runner;
}

function parseJwtExpiresAtMs(token: string | null | undefined): number | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length < 2 || !parts[1]) return null;
  try {
    const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const pad = "=".repeat((4 - (padded.length % 4)) % 4);
    const parsed = JSON.parse(
      Buffer.from(`${padded}${pad}`, "base64").toString("utf8"),
    ) as { exp?: unknown };
    return typeof parsed.exp === "number" && Number.isFinite(parsed.exp)
      ? parsed.exp * 1000
      : null;
  } catch {
    return null;
  }
}

function isTokenExpiringSoon(
  token: string | null | undefined,
  knownExpiresAtMs: number | null,
): boolean {
  const expMs = knownExpiresAtMs ?? parseJwtExpiresAtMs(token);
  if (expMs === null) return false;
  return Date.now() + PROACTIVE_REFRESH_BUFFER_MS >= expMs;
}

function hashRefreshSource(envRefreshToken: string | undefined): string | null {
  if (!envRefreshToken) return null;
  return createHash("sha256")
    .update(envRefreshToken)
    .digest("hex")
    .slice(0, 16);
}

const persistedOAuthSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1).optional(),
  expiresAtMs: z.number().finite().optional(),
  sourceRefreshHash: z.string().optional(),
});

type LoadPersistedTokensStatus = "loaded" | "not_found" | "mismatch" | "error";

async function loadPersistedUgcTokens(
  envRefreshToken: string | undefined,
  forceReload = false,
): Promise<LoadPersistedTokensStatus> {
  if (loadedPersistedTokens && !forceReload) return "loaded";
  if (!readStudioBlobToken()) {
    loadedPersistedTokens = true;
    return "not_found";
  }
  try {
    // Always bypass Vercel Blob CDN cache when reading rotating OAuth tokens
    // so concurrent Lambdas never read a pre-rotation single-use refresh token.
    const raw = await readStoredAssetBytes(
      UGC_FORMATS_OAUTH_BLOB_PATH,
      16_384,
      {
        useCache: false,
        abortSignal: AbortSignal.timeout(OAUTH_BLOB_READ_TIMEOUT_MS),
      },
    );
    loadedPersistedTokens = true;
    if (!raw || raw.byteLength === 0) return "not_found";
    const parsed = persistedOAuthSchema.safeParse(
      JSON.parse(Buffer.from(raw).toString("utf8")),
    );
    if (!parsed.success) return "error";
    const expectedHash = hashRefreshSource(envRefreshToken);
    // Ignore stale Blob cache if env var was updated with a brand-new re-auth token.
    if (
      expectedHash &&
      parsed.data.sourceRefreshHash &&
      parsed.data.sourceRefreshHash !== expectedHash
    ) {
      return "mismatch";
    }
    cachedAccessToken = parsed.data.accessToken;
    cachedAccessTokenExpiresAtMs =
      parsed.data.expiresAtMs ?? parseJwtExpiresAtMs(parsed.data.accessToken);
    if (parsed.data.refreshToken) {
      cachedRefreshToken = parsed.data.refreshToken;
    }
    return "loaded";
  } catch {
    // Transient Blob read failure: do not latch loadedPersistedTokens so later calls can retry.
    return "error";
  }
}

async function persistUgcTokens(input: {
  accessToken: string;
  refreshToken: string | null;
  expiresAtMs: number | null;
  envRefreshToken: string | undefined;
}): Promise<boolean> {
  const token = readStudioBlobToken();
  if (!token) return false;
  const sourceHash = hashRefreshSource(input.envRefreshToken);
  const payload = JSON.stringify({
    accessToken: input.accessToken,
    ...(input.refreshToken ? { refreshToken: input.refreshToken } : {}),
    ...(input.expiresAtMs ? { expiresAtMs: input.expiresAtMs } : {}),
    ...(sourceHash ? { sourceRefreshHash: sourceHash } : {}),
    updatedAt: new Date().toISOString(),
  });
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await studioPut(
        UGC_FORMATS_OAUTH_BLOB_PATH,
        Buffer.from(payload, "utf8"),
        {
          access: "private",
          token,
          addRandomSuffix: false,
          allowOverwrite: true,
          cacheControlMaxAge: 0,
          contentType: "application/json",
          abortSignal: AbortSignal.timeout(OAUTH_BLOB_WRITE_TIMEOUT_MS),
        },
      );
      return true;
    } catch (error) {
      lastError = error;
    }
  }
  const message = "Failed to persist rotated UGC Formats OAuth tokens to Blob";
  const why =
    lastError instanceof Error ? lastError.message : String(lastError);
  recordCoreWarning(
    { operation: "ugc_formats_oauth_persist" },
    {
      message,
      why,
      fix: "Verify IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN is valid; otherwise other Lambdas cannot see the rotated Clerk refresh token.",
    },
  );
  Sentry.captureMessage(message, {
    level: "error",
    tags: { integration: "ugc-formats-mcp", auth: "persist-failed" },
    extra: { why },
  });
  return false;
}

async function withUgcRefreshLock(
  fn: () => Promise<RefreshResult>,
  failedAccessToken?: string,
): Promise<RefreshResult> {
  if (refreshLockOverride) {
    return refreshLockOverride(fn);
  }
  const env = getEnv();
  if (!env.DATABASE_URL) {
    return fn();
  }
  try {
    // Transaction timeout (30s) strictly exceeds worst-case inner timeouts
    // (4s Blob read + 10s Clerk refresh + 2x6s Blob write = 26s) so Postgres
    // never releases pg_advisory_xact_lock while Clerk/Blob are still in flight.
    return await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(hashtextextended(${UGC_FORMATS_REFRESH_LOCK_KEY}::TEXT, 0))
        `;
        return fn();
      },
      { maxWait: 20_000, timeout: 30_000 },
    );
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    recordCoreWarning(
      { operation: "ugc_formats_oauth_lock" },
      {
        message:
          "Postgres advisory lock failed for UGC Formats OAuth refresh; skipping unlocked Clerk call to prevent refresh-token reuse",
        why,
        fix: "Check Postgres connectivity or transaction timeouts if UGC Formats refreshes fail.",
      },
    );
    // Never redeem a single-use rotating Clerk refresh token without the lock;
    // another Lambda may still hold it. Check Blob once in case it already rotated.
    await loadPersistedUgcTokens(env.UGC_FORMATS_MCP_REFRESH_TOKEN, true);
    if (
      cachedAccessToken &&
      (!failedAccessToken || cachedAccessToken !== failedAccessToken) &&
      !isTokenExpiringSoon(cachedAccessToken, cachedAccessTokenExpiresAtMs)
    ) {
      return { accessToken: cachedAccessToken };
    }
    return {
      accessToken: null,
      failureReason: `Postgres advisory lock failed: ${why}`,
    };
  }
}

export interface UgcFormatBeatBlueprint {
  windowSec: string;
  role: string;
  visualKind:
    | "talking_character_clip"
    | "ai_video_clip"
    | "website_video_clip"
    | "site_capture"
    | "studio_scene"
    | "html_card";
  direction: string;
}

export interface UgcFormatTemplate {
  id: string;
  name: string;
  /** Exact hook type label from ugcformats.com/hooks. */
  hookType: string;
  /** Exact style label from ugcformats.com/styles. */
  style: string;
  /** Observed catalog scale/performance note from ugcformats.com public index. */
  benchmark: string;
  /** Whether this format works best with a persistent Brand Cast character. */
  usesCharacter: boolean;
  /** Hook phrasing formula (brand-agnostic). */
  hookFormula: string;
  /** Snappy 2.0-3.5s beat blueprint matching real Reels/TikTok retention pacing. */
  beats: readonly UgcFormatBeatBlueprint[];
  /** Optional live examples returned by ugcformats.com/api/mcp when connected. */
  liveExamples?: readonly UgcLiveExample[];
}

export interface UgcLiveExample {
  slug: string;
  brand: string;
  hook: string;
  hookType?: string;
  style: string;
  title?: string;
  durationSec?: number;
  views?: number;
  viewsPerFollower?: number;
  saveRatePct?: number;
  url: string;
  transcriptExcerpt?: string;
}

/**
 * Baseline catalog modeled directly on ugcformats.com's public taxonomy
 * (hooks: Showcase, Tutorial, Relatable meme, Review, Listicle, Skit,
 * Problem/Solution, Comparison; styles: Talking head, Hook + demo,
 * Voiceover + B-roll, Screen recording, Split screen, Text overlay).
 */
export const UGC_FORMAT_CATALOG: readonly UgcFormatTemplate[] = [
  {
    id: "talking_head_problem_solution",
    name: "Talking Head Problem/Solution",
    hookType: "Problem/Solution",
    style: "Talking head",
    benchmark:
      "Talking head: 4,847 posts, 497.3K median views on ugcformats.com",
    usesCharacter: true,
    hookFormula:
      "Call out one painful daily bottleneck straight to camera in under 3 seconds, then cut straight to the real product proving the fix.",
    beats: [
      {
        windowSec: "0.0-3.5s",
        role: "Hook (character to camera)",
        visualKind: "talking_character_clip",
        direction:
          "Brand Cast creator talks straight to camera in natural daylight with a punchy 4-word safe-zone caption naming the frustration.",
      },
      {
        windowSec: "3.5-7.0s",
        role: "Product proof cutaway",
        visualKind: "site_capture",
        direction:
          "Cut to real product capture or website video while the same creator voice keeps explaining what changes.",
      },
      {
        windowSec: "7.0-10.5s",
        role: "Moving B-roll payoff",
        visualKind: "ai_video_clip",
        direction:
          "Dynamic live-action B-roll showing the calmer workflow or tangible outcome in real motion.",
      },
      {
        windowSec: "10.5-14.0s",
        role: "Verdict (back to character)",
        visualKind: "talking_character_clip",
        direction:
          "Cut back to the same creator delivering the grounded takeaway straight to camera.",
      },
      {
        windowSec: "14.0-16.5s",
        role: "CTA close",
        visualKind: "html_card",
        direction:
          "One crisp 2.5s branded end-card with real brand logo and exact URL.",
      },
    ],
  },
  {
    id: "hook_demo_showcase",
    name: "Hook + Demo Showcase",
    hookType: "Showcase",
    style: "Hook + demo",
    benchmark:
      "Showcase: 4,802 posts (1.1x typical views) + Hook + demo (569 posts) on ugcformats.com",
    usesCharacter: true,
    hookFormula:
      "Open on the end result or concrete curiosity hook in camera, then immediately show the real site or workflow doing one job.",
    beats: [
      {
        windowSec: "0.0-3.5s",
        role: "Curiosity hook (character)",
        visualKind: "talking_character_clip",
        direction:
          "Creator leans in on handheld phone camera with a sharp 3-5 word hook.",
      },
      {
        windowSec: "3.5-7.5s",
        role: "Real motion demo",
        visualKind: "website_video_clip",
        direction:
          "Use real website video clip when available (else ai_video_clip) to show active product motion.",
      },
      {
        windowSec: "7.5-11.0s",
        role: "Live screen proof",
        visualKind: "site_capture",
        direction:
          "Show the real product screen with a crisp callout while voiceover continues.",
      },
      {
        windowSec: "11.0-13.5s",
        role: "CTA close",
        visualKind: "html_card",
        direction: "Crisp 2.5s closing card with official logo and exact URL.",
      },
    ],
  },
  {
    id: "relatable_meme_pov",
    name: "Relatable POV / Skit",
    hookType: "Relatable meme",
    style: "Talking head",
    benchmark:
      "Relatable meme: 2,465 posts, 1.8x typical views (highest lift on ugcformats.com)",
    usesCharacter: true,
    hookFormula:
      "POV framing of an absurd universal industry moment the buyer lived this week, followed by the plain-spoken shift.",
    beats: [
      {
        windowSec: "0.0-4.0s",
        role: "POV setup (character)",
        visualKind: "talking_character_clip",
        direction:
          "Creator delivers a deadpan relatable POV line straight to camera with clean top-center POV text.",
      },
      {
        windowSec: "4.0-8.0s",
        role: "Visual contrast B-roll",
        visualKind: "ai_video_clip",
        direction:
          "Real moving cinematic B-roll illustrating the calmer alternative in motion.",
      },
      {
        windowSec: "8.0-12.0s",
        role: "Punchline takeaway (character)",
        visualKind: "talking_character_clip",
        direction:
          "Same creator closes the loop on camera with the crisp practical fix.",
      },
      {
        windowSec: "12.0-14.5s",
        role: "CTA close",
        visualKind: "html_card",
        direction: "Short 2.5s branded CTA card.",
      },
    ],
  },
  {
    id: "voiceover_broll_listicle",
    name: "Voiceover + Moving B-Roll Breakdown",
    hookType: "Listicle",
    style: "Voiceover + B-roll",
    benchmark:
      "Listicle (1,803 posts) + Voiceover + B-roll (1,082 posts) on ugcformats.com",
    usesCharacter: false,
    hookFormula:
      "Open on kinetic real-world motion with a sharp 3-5 word counter-intuitive headline, then cut briskly every 2.5-3.5s across motion, real site proof and CTA.",
    beats: [
      {
        windowSec: "0.0-3.5s",
        role: "Kinetic motion hook",
        visualKind: "ai_video_clip",
        direction:
          "Real moving 9:16 video clip (bfl/flux-3.1-video) with bold 3-5 word safe-zone headline.",
      },
      {
        windowSec: "3.5-7.0s",
        role: "Product proof",
        visualKind: "site_capture",
        direction:
          "Real live site screenshot framed cleanly with a 1-line insight.",
      },
      {
        windowSec: "7.0-10.5s",
        role: "Second motion cutaway",
        visualKind: "ai_video_clip",
        direction:
          "Second distinct moving video clip (or website_video_clip) keeping visual momentum high.",
      },
      {
        windowSec: "10.5-13.0s",
        role: "CTA close",
        visualKind: "html_card",
        direction: "Single crisp 2.5s branded CTA card with real logo and URL.",
      },
    ],
  },
];

const mcpPostSchema = z.object({
  slug: z.string(),
  title: z.string().nullish(),
  brand: z.string().nullish(),
  brand_name: z.string().nullish(),
  brandName: z.string().nullish(),
  hook: z.string().nullish(),
  hook_type: z.string().nullish(),
  hookType: z.string().nullish(),
  style: z.string().nullish(),
  duration_sec: z.number().nullish(),
  durationSec: z.number().nullish(),
  views: z.number().nullish(),
  views_per_follower: z.number().nullish(),
  viewsPerFollower: z.number().nullish(),
  save_rate_pct: z.number().nullish(),
  saveRatePct: z.number().nullish(),
  url: z.string().nullish(),
  transcript: z.union([z.string(), z.array(z.unknown())]).nullish(),
  caption: z.string().nullish(),
});

const cachedSearchBlobSchema = z.object({
  expiresAtMs: z.number().finite(),
  examples: z.array(
    z.object({
      slug: z.string(),
      brand: z.string(),
      hook: z.string(),
      hookType: z.string().optional(),
      style: z.string(),
      title: z.string().optional(),
      durationSec: z.number().optional(),
      views: z.number().optional(),
      viewsPerFollower: z.number().optional(),
      saveRatePct: z.number().optional(),
      url: z.string(),
      transcriptExcerpt: z.string().optional(),
    }),
  ),
});

function reportTokenExpiredToSentry(detail: {
  status: number;
  refreshAttempted: boolean;
  reason: string;
}): void {
  const now = Date.now();
  if (now - lastExpiryAlertAtMs < SENTRY_EXPIRY_ALERT_COOLDOWN_MS) return;
  lastExpiryAlertAtMs = now;
  const message =
    "UGC Formats MCP OAuth token expired or unauthorized. Re-authenticate with ugcformats.com and update UGC_FORMATS_MCP_TOKEN / UGC_FORMATS_MCP_REFRESH_TOKEN.";
  recordCoreWarning(
    { operation: "ugc_formats_mcp_auth" },
    {
      message,
      why: detail.reason,
      fix: "Run the ugcformats.com OAuth sign-in flow and update UGC_FORMATS_MCP_TOKEN and UGC_FORMATS_MCP_REFRESH_TOKEN in environment variables.",
    },
    detail,
  );
  Sentry.captureMessage(message, {
    level: "warning",
    tags: { integration: "ugc-formats-mcp", auth: "token-expired" },
    extra: detail,
  });
}

interface RefreshResult {
  accessToken: string | null;
  failureReason?: string;
}

async function refreshUgcFormatsAccessToken(input: {
  failedAccessToken?: string;
  refreshToken?: string | null;
  clientId?: string | null;
}): Promise<RefreshResult> {
  const hasExplicitOverride = Boolean(input.refreshToken?.trim());
  const runRefreshUnlocked = async (): Promise<RefreshResult> => {
    const env = getEnv();
    // Before spending a single-use rotating Clerk refresh token, check inside
    // the distributed lock whether another Lambda already rotated and persisted
    // a fresh access/refresh token pair to Blob.
    if (!hasExplicitOverride) {
      const reloadStatus = await loadPersistedUgcTokens(
        env.UGC_FORMATS_MCP_REFRESH_TOKEN,
        true,
      );
      if (reloadStatus === "error") {
        // Never fall back to env refresh token if Blob read failed transiently:
        // another Lambda may have already rotated the single-use token.
        return {
          accessToken: null,
          failureReason:
            "Blob OAuth token reload failed inside refresh lock; skipped Clerk call to prevent token-family revocation",
        };
      }
      if (
        cachedAccessToken &&
        (!input.failedAccessToken ||
          cachedAccessToken !== input.failedAccessToken) &&
        !isTokenExpiringSoon(cachedAccessToken, cachedAccessTokenExpiresAtMs)
      ) {
        return { accessToken: cachedAccessToken };
      }
    }
    const refreshToken =
      input.refreshToken?.trim() ||
      cachedRefreshToken ||
      env.UGC_FORMATS_MCP_REFRESH_TOKEN ||
      null;
    const clientId =
      input.clientId?.trim() ?? env.UGC_FORMATS_MCP_CLIENT_ID ?? null;
    if (!refreshToken || !clientId) {
      return {
        accessToken: null,
        failureReason: "Missing UGC_FORMATS_MCP_REFRESH_TOKEN or client_id",
      };
    }
    try {
      const body = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
        resource: UGC_FORMATS_MCP_URL,
      });
      const res = await fetch(UGC_FORMATS_OAUTH_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: AbortSignal.timeout(OAUTH_CLERK_REFRESH_TIMEOUT_MS),
      });
      if (!res.ok) {
        const rawErr = await res.text().catch(() => "");
        let clerkErr = `HTTP ${res.status}`;
        try {
          const parsedErr = JSON.parse(rawErr) as {
            error?: string;
            error_description?: string;
          };
          if (parsedErr.error) {
            clerkErr = `HTTP ${res.status} (${parsedErr.error}${parsedErr.error_description ? `: ${parsedErr.error_description}` : ""})`;
          }
        } catch {
          if (rawErr.trim()) {
            clerkErr = `HTTP ${res.status} (${rawErr.trim().slice(0, 140)})`;
          }
        }
        return {
          accessToken: null,
          failureReason: `Clerk token refresh failed with ${clerkErr}`,
        };
      }
      const tok = (await res.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
      };
      if (!tok.access_token) {
        return {
          accessToken: null,
          failureReason: "Clerk token refresh returned no access_token",
        };
      }
      const expiresAtMs =
        parseJwtExpiresAtMs(tok.access_token) ??
        (typeof tok.expires_in === "number" && Number.isFinite(tok.expires_in)
          ? Date.now() + tok.expires_in * 1000
          : null);
      if (!hasExplicitOverride) {
        cachedAccessToken = tok.access_token;
        cachedAccessTokenExpiresAtMs = expiresAtMs;
        if (tok.refresh_token) cachedRefreshToken = tok.refresh_token;
        await persistUgcTokens({
          accessToken: tok.access_token,
          refreshToken: cachedRefreshToken,
          expiresAtMs,
          envRefreshToken: env.UGC_FORMATS_MCP_REFRESH_TOKEN,
        });
      }
      return { accessToken: tok.access_token };
    } catch (error) {
      return {
        accessToken: null,
        failureReason: `Clerk token refresh threw: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  };

  if (hasExplicitOverride) return runRefreshUnlocked();
  if (inFlightRefresh) return inFlightRefresh;
  inFlightRefresh = withUgcRefreshLock(
    runRefreshUnlocked,
    input.failedAccessToken,
  ).finally(() => {
    inFlightRefresh = null;
  });
  return inFlightRefresh;
}

async function parseMcpResponse(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  const raw = await response.text();
  if (contentType.includes("text/event-stream")) {
    const dataLines = raw
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    for (let i = dataLines.length - 1; i >= 0; i--) {
      try {
        return JSON.parse(dataLines[i]!);
      } catch {
        // continue to prior SSE frame
      }
    }
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function callUgcFormatsMcp(input: {
  token: string;
  sessionId?: string | null;
  method: string;
  params: Record<string, unknown>;
  id: number;
}): Promise<{
  status: number;
  sessionId: string | null;
  payload: unknown;
}> {
  const response = await fetch(UGC_FORMATS_MCP_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(input.sessionId ? { "Mcp-Session-Id": input.sessionId } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: input.id,
      method: input.method,
      params: input.params,
    }),
    signal: AbortSignal.timeout(MCP_TIMEOUT_MS),
  });
  const sessionId =
    response.headers.get("mcp-session-id") ?? input.sessionId ?? null;
  if (!response.ok) {
    return { status: response.status, sessionId, payload: null };
  }
  return {
    status: response.status,
    sessionId,
    payload: await parseMcpResponse(response),
  };
}

const OFF_TOPIC_OR_UNSAFE_UGC_RE =
  /\b(wet wipes|yellow teeth|bum\b|ass\b|shit|fuck|bitch|dick|pussy|horny|drunk|hangover|boyfriend|girlfriend|cheat on you|cheated on|tinder)\b/i;

/** Filters out NSFW profanity and off-topic relationship drama riding SaaS brand tags. */
export function isCleanRelevantUgcExample(example: {
  hook?: string | null;
  title?: string | null;
  caption?: string | null;
  transcriptExcerpt?: string | null;
}): boolean {
  const combined = [
    example.hook ?? "",
    example.title ?? "",
    example.caption ?? "",
    example.transcriptExcerpt ?? "",
  ].join(" ");
  return !OFF_TOPIC_OR_UNSAFE_UGC_RE.test(combined);
}

export interface UgcAnalogProfile {
  brands: string[];
  industries: string[];
}

/**
 * Analog-brand + industry mapping straight from ugcformats.com's indexed brands
 * and industries (`list_filters`), prioritizing brand description over post brief
 * so consumer/beauty/fitness/ecommerce/SaaS brands don't all collapse into ChatGPT.
 */
export function inferUgcAnalogProfile(brandOrBrief: string): UgcAnalogProfile {
  const lower = brandOrBrief.toLowerCase();
  if (
    /\b(skincare|serum|cleanser|moisturizer|makeup|cosmetic|beauty|haircare|shampoo|fragrance|perfume|nails)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["The Ordinary", "CeraVe", "e.l.f. Cosmetics", "Laneige"],
      industries: ["Beauty"],
    };
  }
  if (
    /\b(fitness|workout|gym|running|marathon|nutrition|calorie|supplement|protein|wellness|sleep|wearable)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Strava", "Oura", "MyFitnessPal", "Cal AI"],
      industries: ["Health & fitness"],
    };
  }
  if (
    /\b(coffee|matcha|beverage|drink|snack|restaurant|recipe|kitchen|food|bakery|meal)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Stanley", "Owala", "Too Good To Go", "Ninja"],
      industries: ["Food & drink"],
    };
  }
  if (
    /\b(nft|nfts|collectible|collectibles|mint|minting|token|tokenized|cardano|blockchain|web3)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Whatnot", "Letterboxd", "Canva", "Vinted"],
      industries: ["Creative tools", "Money & shopping"],
    };
  }
  if (
    /\b(finance|fintech|budget|bank|banking|credit|invest|cashback|shopping|ecommerce|storefront|checkout|payment)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Rocket Money", "Cleo", "Fetch Rewards", "Vinted"],
      industries: ["Money & shopping"],
    };
  }
  if (
    /\b(learn|course|tutor|study|language|school|university|exam|book|reading|flashcard)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Duolingo", "Quizlet", "Kindle", "Headway"],
      industries: ["Education"],
    };
  }
  if (
    /\b(travel|hotel|flight|trip|outdoors|hiking|music|podcast|cinema|movie|game|gaming)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Skyscanner", "AllTrails", "Letterboxd", "Spotify"],
      industries: ["Travel & entertainment"],
    };
  }
  if (
    /\b(ai|marketing|cmo|social|content|calendar|copywriting|agent|automation)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Claude", "ChatGPT", "Canva", "Notion", "CapCut"],
      industries: ["AI & productivity", "Creative tools"],
    };
  }
  if (
    /\b(design|figma|video editing|photo|graphic|creative|studio|illustration)\b/i.test(
      lower,
    )
  ) {
    return {
      brands: ["Figma", "Canva", "CapCut", "DaVinci Resolve"],
      industries: ["Creative tools"],
    };
  }
  if (
    /\b(plan|organize|workflow|productivity|saas|founder|team)\b/i.test(lower)
  ) {
    return {
      brands: ["Notion", "Claude", "Structured", "Tiimo"],
      industries: ["AI & productivity"],
    };
  }
  return {
    brands: ["Claude", "ChatGPT", "Canva", "Notion"],
    industries: ["AI & productivity", "Creative tools"],
  };
}

/**
 * Analog-brand mapping straight from ugcformats.com/mcp/skill.md so any SaaS,
 * AI, creator, consumer, or digital-collectible brand finds real high-reach UGC
 * hits even when its exact product isn't in the indexed brands yet.
 */
export function inferUgcAnalogBrands(briefOrCategory: string): string[] {
  return inferUgcAnalogProfile(briefOrCategory).brands;
}

function normalizeUgcLanguage(language?: string | null): string {
  const raw = (language ?? "").trim().toLowerCase();
  if (!raw) return "en";
  if (raw.startsWith("zh")) return "zh-hans";
  const short = raw.split(/[-_]/)[0] ?? "en";
  return short.length === 2 ? short : "en";
}

function formatTimedTranscript(rawTranscript: unknown): string | undefined {
  if (typeof rawTranscript === "string" && rawTranscript.trim()) {
    return rawTranscript.trim().slice(0, 650);
  }
  if (!Array.isArray(rawTranscript)) return undefined;
  const parts: string[] = [];
  for (const seg of rawTranscript) {
    if (typeof seg === "string" && seg.trim()) {
      parts.push(seg.trim());
      continue;
    }
    if (!seg || typeof seg !== "object") continue;
    const rec = seg as { atSec?: unknown; start?: unknown; text?: unknown };
    const text = typeof rec.text === "string" ? rec.text.trim() : "";
    if (!text) continue;
    const sec =
      typeof rec.atSec === "number"
        ? rec.atSec
        : typeof rec.start === "number"
          ? rec.start
          : null;
    parts.push(sec !== null ? `[${sec.toFixed(1)}s] ${text}` : text);
  }
  const joined = parts.join(" ").trim();
  return joined ? joined.slice(0, 650) : undefined;
}

function extractMcpJsonText(payload: unknown): unknown {
  const rpc = payload as {
    result?: {
      content?: Array<{ text?: string }>;
      structuredContent?: unknown;
    };
  } | null;
  if (rpc?.result?.structuredContent) return rpc.result.structuredContent;
  const rawText = rpc?.result?.content?.[0]?.text;
  if (!rawText) return null;
  try {
    return JSON.parse(rawText);
  } catch {
    return rawText;
  }
}

function buildSearchCacheKey(input: {
  query?: string;
  brands?: readonly string[];
  industries?: readonly string[];
  styles?: readonly string[];
  hookTypes?: readonly string[];
  language?: string;
  speech?: "spoken" | "silent";
  maxDurationSec?: number;
  minSaveRatePct?: number;
}): string {
  const normalized = JSON.stringify({
    q: input.query?.trim().toLowerCase() ?? "",
    b: [...(input.brands ?? [])].sort(),
    i: [...(input.industries ?? [])].sort(),
    s: [...(input.styles ?? [])].sort(),
    h: [...(input.hookTypes ?? [])].sort(),
    l: input.language ?? "en",
    sp: input.speech ?? "",
    d: input.maxDurationSec ?? null,
    sr: input.minSaveRatePct ?? null,
  });
  return createHash("sha256").update(normalized).digest("hex").slice(0, 24);
}

function setSearchMemoryCache(key: string, entry: CachedSearchEntry): void {
  if (searchMemoryCache.has(key)) {
    searchMemoryCache.delete(key);
  }
  while (searchMemoryCache.size >= SEARCH_MEMORY_CACHE_MAX_ENTRIES) {
    const oldestKey = searchMemoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    searchMemoryCache.delete(oldestKey);
  }
  searchMemoryCache.set(key, entry);
}

function searchCacheBlobPath(cacheKey: string): string {
  const utcDay = new Date().toISOString().slice(0, 10);
  return `${UGC_FORMATS_CACHE_BLOB_PREFIX}${utcDay}/${cacheKey}.json`;
}

async function readCachedUgcSearch(
  cacheKey: string,
  allowBlobCache: boolean,
): Promise<UgcLiveExample[] | null> {
  const now = Date.now();
  const mem = searchMemoryCache.get(cacheKey);
  if (mem) {
    if (mem.expiresAtMs > now) return mem.examples;
    searchMemoryCache.delete(cacheKey);
  }
  if (!allowBlobCache || !readStudioBlobToken()) return null;
  try {
    const raw = await readStoredAssetBytes(
      searchCacheBlobPath(cacheKey),
      65_536,
      { abortSignal: AbortSignal.timeout(OAUTH_BLOB_READ_TIMEOUT_MS) },
    );
    if (!raw || raw.byteLength === 0) return null;
    const parsed = cachedSearchBlobSchema.safeParse(
      JSON.parse(Buffer.from(raw).toString("utf8")),
    );
    if (!parsed.success || parsed.data.expiresAtMs <= now) return null;
    setSearchMemoryCache(cacheKey, parsed.data);
    return parsed.data.examples;
  } catch {
    return null;
  }
}

async function writeCachedUgcSearch(
  cacheKey: string,
  examples: UgcLiveExample[],
  allowBlobCache: boolean,
): Promise<void> {
  if (examples.length === 0) {
    // Short in-memory negative cache prevents sparse filters from burning quota repeatedly.
    setSearchMemoryCache(cacheKey, {
      expiresAtMs: Date.now() + SEARCH_NEGATIVE_CACHE_TTL_MS,
      examples: [],
    });
    return;
  }
  const entry: CachedSearchEntry = {
    expiresAtMs: Date.now() + SEARCH_CACHE_TTL_MS,
    examples,
  };
  setSearchMemoryCache(cacheKey, entry);
  if (!allowBlobCache) return;
  const token = readStudioBlobToken();
  if (!token) return;
  try {
    await studioPut(
      searchCacheBlobPath(cacheKey),
      Buffer.from(JSON.stringify(entry), "utf8"),
      {
        access: "private",
        token,
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json",
        abortSignal: AbortSignal.timeout(OAUTH_BLOB_WRITE_TIMEOUT_MS),
      },
    );
  } catch {
    // Non-fatal: in-memory cache still saves quota on this instance.
  }
}

/**
 * Queries the official ugcformats.com MCP server over Streamable HTTP using
 * the analog-brand workflow from ugcformats.com/mcp/skill.md (`initialize` ->
 * `search_posts` sorted by reach -> `get_post` for full timed transcripts).
 *
 * Serializes OAuth token refresh across concurrent Vercel Lambdas with a
 * Postgres advisory lock + CDN-bypassing Blob persistence so Clerk's single-use
 * rotating refresh tokens are never redeemed twice, caches verified search hits
 * for 24h to stay well inside the 100 unique posts/day quota, and fires a
 * deduplicated Sentry warning if auth expires while failing open.
 */
export async function searchLiveUgcFormatsMcp(input: {
  query?: string;
  brands?: readonly string[];
  industries?: readonly string[];
  styles?: readonly string[];
  hookTypes?: readonly string[];
  language?: string | null;
  speech?: "spoken" | "silent";
  maxDurationSec?: number;
  minSaveRatePct?: number;
  limit?: number;
  bypassCache?: boolean;
  token?: string | null;
  refreshToken?: string | null;
  clientId?: string | null;
}): Promise<UgcLiveExample[]> {
  if (input.token === "") return [];
  const env = getEnv();
  const hasExplicitToken = Boolean(input.token?.trim());
  const normalizedLang = normalizeUgcLanguage(input.language);
  const maxDurationSec = input.maxDurationSec ?? 35;
  const cacheKey = buildSearchCacheKey({
    query: input.query,
    brands: input.brands,
    industries: input.industries,
    styles: input.styles,
    hookTypes: input.hookTypes,
    language: normalizedLang,
    speech: input.speech,
    maxDurationSec,
    minSaveRatePct: input.minSaveRatePct,
  });

  if (!input.bypassCache) {
    const cached = await readCachedUgcSearch(cacheKey, !hasExplicitToken);
    if (cached) return cached;
  }

  if (!hasExplicitToken) {
    await loadPersistedUgcTokens(env.UGC_FORMATS_MCP_REFRESH_TOKEN);
  }
  let token =
    input.token?.trim() || cachedAccessToken || env.UGC_FORMATS_MCP_TOKEN || "";

  // Proactively refresh within 15 minutes of JWT expiry (or when only a refresh token is configured).
  const canRefresh = Boolean(
    input.refreshToken?.trim() ||
      cachedRefreshToken ||
      env.UGC_FORMATS_MCP_REFRESH_TOKEN,
  );
  let proactiveAttempt: RefreshResult | null = null;
  if (
    !hasExplicitToken &&
    canRefresh &&
    (!token || isTokenExpiringSoon(token, cachedAccessTokenExpiresAtMs))
  ) {
    proactiveAttempt = await refreshUgcFormatsAccessToken({
      failedAccessToken: token || undefined,
      refreshToken: input.refreshToken,
      clientId: input.clientId,
    });
    if (proactiveAttempt.accessToken) {
      token = proactiveAttempt.accessToken;
    }
  }
  if (!token) return [];

  const runSession = async (accessToken: string) => {
    const init = await callUgcFormatsMcp({
      token: accessToken,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "sokosumi-cmo", version: "1.0" },
      },
      id: 1,
    });
    if (init.status === 401 || init.status === 403) {
      return { unauthorized: true as const, status: init.status, examples: [] };
    }
    if (init.status < 200 || init.status >= 300) {
      return {
        unauthorized: false as const,
        status: init.status,
        examples: [],
      };
    }

    const queryRows = async (
      searchArgs: Record<string, unknown>,
      rpcId: number,
    ): Promise<
      | { unauthorized: true; status: number; rows: [] }
      | { unauthorized: false; status: number; rows: unknown[] }
    > => {
      const search = await callUgcFormatsMcp({
        token: accessToken,
        sessionId: init.sessionId,
        method: "tools/call",
        params: { name: "search_posts", arguments: searchArgs },
        id: rpcId,
      });
      if (search.status === 401 || search.status === 403) {
        return { unauthorized: true, status: search.status, rows: [] };
      }
      const parsed = extractMcpJsonText(search.payload) as
        | { posts?: unknown[]; items?: unknown[] }
        | unknown[]
        | null;
      const rows = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.posts)
          ? parsed.posts
          : Array.isArray(parsed?.items)
            ? parsed.items
            : [];
      return { unauthorized: false, status: search.status, rows };
    };

    const baseArgs: Record<string, unknown> = {
      type: "video",
      sort: "reach",
      limit: Math.min(input.limit ?? 5, 6),
      max_duration_sec: maxDurationSec,
      languages: [normalizedLang],
      ...(input.speech ? { speech: input.speech } : {}),
      ...(input.query?.trim()
        ? { query: input.query.trim().slice(0, 60) }
        : {}),
      ...(input.styles?.length ? { styles: input.styles } : {}),
      ...(input.hookTypes?.length ? { hook_types: input.hookTypes } : {}),
    };

    const primaryArgs: Record<string, unknown> = {
      ...baseArgs,
      ...(input.brands?.length
        ? { brands: input.brands }
        : input.industries?.length
          ? { industries: input.industries }
          : {}),
      ...(input.minSaveRatePct !== undefined
        ? { min_save_rate_pct: input.minSaveRatePct }
        : {}),
    };

    const primary = await queryRows(primaryArgs, 2);
    if (primary.unauthorized) {
      return {
        unauthorized: true as const,
        status: primary.status,
        examples: [],
      };
    }

    const dedupedRows: unknown[] = [];
    const seenRawSlugs = new Set<string>();
    const appendUniqueRows = (incoming: unknown[]) => {
      for (const row of incoming) {
        const slug =
          row &&
          typeof row === "object" &&
          typeof (row as { slug?: unknown }).slug === "string"
            ? (row as { slug: string }).slug
            : null;
        if (slug && seenRawSlugs.has(slug)) continue;
        if (slug) seenRawSlugs.add(slug);
        dedupedRows.push(row);
      }
    };
    appendUniqueRows(primary.rows);

    let ranIndustrySearch = Boolean(
      !input.brands?.length && input.industries?.length,
    );
    // Broaden gracefully when strict brand + save-rate filter yields too few unique hits.
    if (dedupedRows.length < 2 && input.minSaveRatePct !== undefined) {
      const relaxedUsesIndustry = Boolean(
        !input.brands?.length && input.industries?.length,
      );
      if (relaxedUsesIndustry) ranIndustrySearch = true;
      const relaxed = await queryRows(
        {
          ...baseArgs,
          limit: 3,
          ...(input.brands?.length
            ? { brands: input.brands }
            : input.industries?.length
              ? { industries: input.industries }
              : {}),
        },
        3,
      );
      if (relaxed.unauthorized) {
        return {
          unauthorized: true as const,
          status: relaxed.status,
          examples: [],
        };
      }
      appendUniqueRows(relaxed.rows);
    }
    if (
      dedupedRows.length < 2 &&
      input.industries?.length &&
      !ranIndustrySearch
    ) {
      const byIndustry = await queryRows(
        {
          ...baseArgs,
          limit: 3,
          industries: input.industries,
        },
        4,
      );
      if (byIndustry.unauthorized) {
        return {
          unauthorized: true as const,
          status: byIndustry.status,
          examples: [],
        };
      }
      appendUniqueRows(byIndustry.rows);
    }

    const seenSlugs = new Set<string>();
    const examples: UgcLiveExample[] = [];
    let openId = 10;
    let openedCount = 0;
    for (const row of dedupedRows) {
      if (examples.length >= 3) break;
      const checked = mcpPostSchema.safeParse(row);
      if (!checked.success) continue;
      if (seenSlugs.has(checked.data.slug)) continue;
      seenSlugs.add(checked.data.slug);
      if (
        !isCleanRelevantUgcExample({
          hook: checked.data.hook,
          title: checked.data.title,
          caption: checked.data.caption,
        })
      ) {
        continue;
      }

      let transcript = formatTimedTranscript(checked.data.transcript);
      let caption = checked.data.caption ?? undefined;
      // Open top hits with get_post per ugcformats.com/mcp/skill.md to fetch timed transcripts,
      // capped by actual get_post calls so NSFW rejects don't burn daily quota.
      if (!transcript && examples.length < 2 && openedCount < 3) {
        openedCount += 1;
        const opened = await callUgcFormatsMcp({
          token: accessToken,
          sessionId: init.sessionId,
          method: "tools/call",
          params: {
            name: "get_post",
            arguments: { slug: checked.data.slug },
          },
          id: openId++,
        }).catch(() => null);
        const detail = opened ? extractMcpJsonText(opened.payload) : null;
        if (detail && typeof detail === "object" && !Array.isArray(detail)) {
          // ugcformats.com get_post wraps fields inside `{ post: { transcript, caption, ... } }`.
          const maybePost = (detail as { post?: unknown }).post;
          const unwrapped =
            maybePost &&
            typeof maybePost === "object" &&
            !Array.isArray(maybePost)
              ? (maybePost as Record<string, unknown>)
              : (detail as Record<string, unknown>);
          transcript = formatTimedTranscript(unwrapped.transcript);
          if (!caption && typeof unwrapped.caption === "string") {
            caption = unwrapped.caption;
          }
        }
      }
      if (
        !isCleanRelevantUgcExample({
          hook: checked.data.hook,
          title: checked.data.title,
          caption,
          transcriptExcerpt: transcript,
        })
      ) {
        continue;
      }

      const hookType =
        checked.data.hookType ?? checked.data.hook_type ?? undefined;
      const durationSec =
        checked.data.durationSec ?? checked.data.duration_sec ?? undefined;
      const viewsPerFollower =
        checked.data.viewsPerFollower ??
        checked.data.views_per_follower ??
        undefined;
      const saveRatePct =
        checked.data.saveRatePct ?? checked.data.save_rate_pct ?? undefined;

      examples.push({
        slug: checked.data.slug,
        brand:
          checked.data.brand ??
          checked.data.brandName ??
          checked.data.brand_name ??
          "Unknown",
        hook: checked.data.hook ?? hookType ?? "Showcase",
        ...(hookType ? { hookType } : {}),
        style: checked.data.style ?? "Talking head",
        ...(checked.data.title ? { title: checked.data.title.trim() } : {}),
        ...(durationSec != null ? { durationSec } : {}),
        ...(checked.data.views != null ? { views: checked.data.views } : {}),
        ...(viewsPerFollower != null ? { viewsPerFollower } : {}),
        ...(saveRatePct != null ? { saveRatePct } : {}),
        url:
          checked.data.url ??
          `https://www.ugcformats.com/formats/${checked.data.slug}`,
        ...(transcript ? { transcriptExcerpt: transcript } : {}),
      });
    }
    return { unauthorized: false as const, status: 200, examples };
  };

  try {
    const first = await runSession(token);
    if (!first.unauthorized) {
      await writeCachedUgcSearch(cacheKey, first.examples, !hasExplicitToken);
      return first.examples;
    }

    // Never mutate global OAuth state when caller passed an explicit token without an explicit refreshToken,
    // and never trigger a second Clerk refresh if proactive refresh already failed on this call.
    const mayAttempt401Refresh =
      (!hasExplicitToken || Boolean(input.refreshToken?.trim())) &&
      !(proactiveAttempt && !proactiveAttempt.accessToken);

    const refreshed: RefreshResult = mayAttempt401Refresh
      ? await refreshUgcFormatsAccessToken({
          failedAccessToken: token,
          refreshToken: input.refreshToken,
          clientId: input.clientId,
        })
      : (proactiveAttempt ?? {
          accessToken: null,
          failureReason: `UGC Formats MCP returned HTTP ${first.status} for caller-supplied token`,
        });

    if (refreshed.accessToken) {
      const second = await runSession(refreshed.accessToken);
      if (!second.unauthorized) {
        await writeCachedUgcSearch(
          cacheKey,
          second.examples,
          !hasExplicitToken,
        );
        return second.examples;
      }
      reportTokenExpiredToSentry({
        status: second.status,
        refreshAttempted: true,
        reason: `Refreshed UGC Formats MCP token was still rejected with HTTP ${second.status}`,
      });
      return [];
    }

    reportTokenExpiredToSentry({
      status: first.status,
      refreshAttempted: Boolean(
        proactiveAttempt ||
          (mayAttempt401Refresh &&
            (input.refreshToken ||
              cachedRefreshToken ||
              env.UGC_FORMATS_MCP_REFRESH_TOKEN)),
      ),
      reason:
        refreshed.failureReason ??
        `UGC Formats MCP returned HTTP ${first.status} and token refresh failed or was not configured`,
    });
    return [];
  } catch {
    return [];
  }
}

/**
 * Selects the best ugcformats.com template for a short-video brief, rotating
 * away from recently used format IDs and enriching with live MCP examples when
 * `UGC_FORMATS_MCP_TOKEN` is available.
 */
export async function resolveUgcFormatForPiece(input: {
  brief: string;
  brandContext?: string | null;
  language?: string | null;
  hasCharacter: boolean;
  hasWebsiteVideo: boolean;
  recentFormatIds?: readonly string[];
  mcpQuery?: string | null;
  mcpBrands?: readonly string[];
  mcpToken?: string | null;
}): Promise<UgcFormatTemplate> {
  const lower = input.brief.toLowerCase();
  const candidates = UGC_FORMAT_CATALOG.filter((fmt) =>
    input.hasCharacter ? true : !fmt.usesCharacter,
  );
  const pool = candidates.length > 0 ? candidates : UGC_FORMAT_CATALOG;
  const recent = new Set(input.recentFormatIds ?? []);
  const fresh = pool.filter((fmt) => !recent.has(fmt.id));
  const eligible = fresh.length > 0 ? fresh : pool;

  let picked: UgcFormatTemplate;
  if (
    input.hasCharacter &&
    /(meme|pov|joke|absurd|everyone approved|nobody|offline|final)/i.test(lower)
  ) {
    picked =
      eligible.find((f) => f.id === "relatable_meme_pov") ?? eligible[0]!;
  } else if (
    input.hasCharacter &&
    (input.hasWebsiteVideo ||
      /(walkthrough|demo|scroll|upload|preview|studio|show)/i.test(lower))
  ) {
    picked =
      eligible.find((f) => f.id === "hook_demo_showcase") ?? eligible[0]!;
  } else if (input.hasCharacter) {
    picked =
      eligible.find((f) => f.id === "talking_head_problem_solution") ??
      eligible[0]!;
  } else {
    picked =
      eligible.find((f) => f.id === "voiceover_broll_listicle") ?? eligible[0]!;
  }

  // Match analog brands/industries against the brand's actual product context
  // first so a beauty/fitness/food brand isn't misrouted by post-brief words like "video".
  const analogSource = input.brandContext?.trim() || input.brief;
  const analog = inferUgcAnalogProfile(analogSource);
  const brands = input.mcpBrands?.length ? input.mcpBrands : analog.brands;
  const liveExamples = await searchLiveUgcFormatsMcp({
    ...(input.mcpQuery ? { query: input.mcpQuery } : {}),
    brands,
    industries: analog.industries,
    styles: [picked.style],
    language: input.language,
    ...(picked.usesCharacter ? { speech: "spoken" as const } : {}),
    maxDurationSec: 35,
    minSaveRatePct: 0.5,
    limit: 5,
    token: input.mcpToken,
  });

  return liveExamples.length > 0 ? { ...picked, liveExamples } : picked;
}

/** Compact prompt guidance block describing the chosen ugcformats.com structure. */
export function formatUgcGuidance(format: UgcFormatTemplate): string {
  const beatLines = format.beats.map(
    (b, i) =>
      `  ${i + 1}. ${b.windowSec} [${b.visualKind}] ${b.role}: ${b.direction}`,
  );
  const liveLines =
    format.liveExamples && format.liveExamples.length > 0
      ? [
          "Live ugcformats.com reference hits (mirror the timed hook pacing & beat rhythm only; never copy brand or text):",
          ...format.liveExamples.map((ex) => {
            const stats = [
              ex.durationSec ? `${Math.round(ex.durationSec)}s` : null,
              ex.views ? `${ex.views.toLocaleString()} views` : null,
              ex.viewsPerFollower
                ? `${Math.round(ex.viewsPerFollower)}x followers`
                : null,
              ex.saveRatePct ? `${ex.saveRatePct.toFixed(1)}% saves` : null,
            ]
              .filter(Boolean)
              .join(", ");
            return `  - ${ex.brand} (${ex.style}${ex.hookType ? ` / ${ex.hookType}` : ""}${stats ? `, ${stats}` : ""}) | hook: "${ex.hook}" | ${ex.url}${ex.transcriptExcerpt ? ` | timed transcript: "${ex.transcriptExcerpt}"` : ""}`;
          }),
        ]
      : [];
  return [
    `UGC FORMAT BLUEPRINT (from ugcformats.com): ${format.name}`,
    `Hook type: ${format.hookType} | Style: ${format.style} | Benchmark: ${format.benchmark}`,
    `Hook formula: ${format.hookFormula}`,
    "Recommended snappy beat arc:",
    ...beatLines,
    ...liveLines,
  ].join("\n");
}
