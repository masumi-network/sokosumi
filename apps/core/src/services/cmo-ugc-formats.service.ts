import { createHash } from "node:crypto";
import * as Sentry from "@sentry/node";
import { z } from "zod";
import { getEnv } from "@/config/env";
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
const MCP_TIMEOUT_MS = 15_000;
const SENTRY_EXPIRY_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;

let cachedAccessToken: string | null = null;
let cachedRefreshToken: string | null = null;
let loadedPersistedTokens = false;
let inFlightRefresh: Promise<string | null> | null = null;
let lastExpiryAlertAtMs = 0;

export function resetUgcFormatsAuthStateForTests(): void {
  cachedAccessToken = null;
  cachedRefreshToken = null;
  loadedPersistedTokens = false;
  inFlightRefresh = null;
  lastExpiryAlertAtMs = 0;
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
  sourceRefreshHash: z.string().optional(),
});

async function loadPersistedUgcTokens(
  envRefreshToken: string | undefined,
  forceReload = false,
): Promise<boolean> {
  if (loadedPersistedTokens && !forceReload) return true;
  if (!readStudioBlobToken()) {
    loadedPersistedTokens = true;
    return false;
  }
  try {
    const raw = await readStoredAssetBytes(UGC_FORMATS_OAUTH_BLOB_PATH, 16_384);
    loadedPersistedTokens = true;
    if (!raw || raw.byteLength === 0) return false;
    const parsed = persistedOAuthSchema.safeParse(
      JSON.parse(Buffer.from(raw).toString("utf8")),
    );
    if (!parsed.success) return false;
    const expectedHash = hashRefreshSource(envRefreshToken);
    // Ignore stale Blob cache if env var was updated with a brand-new re-auth token.
    if (
      expectedHash &&
      parsed.data.sourceRefreshHash &&
      parsed.data.sourceRefreshHash !== expectedHash
    ) {
      return false;
    }
    cachedAccessToken = parsed.data.accessToken;
    if (parsed.data.refreshToken) {
      cachedRefreshToken = parsed.data.refreshToken;
    }
    return true;
  } catch {
    // Transient Blob read failure: do not latch loadedPersistedTokens so later calls can retry.
    return false;
  }
}

async function persistUgcTokens(input: {
  accessToken: string;
  refreshToken: string | null;
  envRefreshToken: string | undefined;
}): Promise<void> {
  const token = readStudioBlobToken();
  if (!token) return;
  try {
    const sourceHash = hashRefreshSource(input.envRefreshToken);
    const payload = JSON.stringify({
      accessToken: input.accessToken,
      ...(input.refreshToken ? { refreshToken: input.refreshToken } : {}),
      ...(sourceHash ? { sourceRefreshHash: sourceHash } : {}),
      updatedAt: new Date().toISOString(),
    });
    await studioPut(UGC_FORMATS_OAUTH_BLOB_PATH, Buffer.from(payload, "utf8"), {
      access: "private",
      token,
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
      abortSignal: AbortSignal.timeout(10_000),
    });
  } catch {
    // Non-fatal: in-memory tokens still work for this invocation.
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
  style: string;
  views?: number;
  viewsPerFollower?: number;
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
  brand: z.string().optional(),
  brand_name: z.string().optional(),
  hook: z.string().optional(),
  hook_type: z.string().optional(),
  style: z.string().optional(),
  views: z.number().optional(),
  views_per_follower: z.number().optional(),
  viewsPerFollower: z.number().optional(),
  url: z.string().optional(),
  transcript: z.string().optional(),
  caption: z.string().optional(),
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

async function refreshUgcFormatsAccessToken(input: {
  failedAccessToken?: string;
  refreshToken?: string | null;
  clientId?: string | null;
}): Promise<string | null> {
  const hasExplicitOverride = Boolean(input.refreshToken?.trim());
  const runRefresh = async (): Promise<string | null> => {
    const env = getEnv();
    // Before spending a single-use refresh token, check if another Lambda
    // already rotated and persisted a newer access/refresh token to Blob.
    if (!hasExplicitOverride) {
      await loadPersistedUgcTokens(env.UGC_FORMATS_MCP_REFRESH_TOKEN, true);
      if (
        cachedAccessToken &&
        input.failedAccessToken &&
        cachedAccessToken !== input.failedAccessToken
      ) {
        return cachedAccessToken;
      }
    }
    const refreshToken =
      input.refreshToken?.trim() ||
      cachedRefreshToken ||
      env.UGC_FORMATS_MCP_REFRESH_TOKEN ||
      null;
    const clientId =
      input.clientId?.trim() ?? env.UGC_FORMATS_MCP_CLIENT_ID ?? null;
    if (!refreshToken || !clientId) return null;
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
        signal: AbortSignal.timeout(MCP_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      const tok = (await res.json()) as {
        access_token?: string;
        refresh_token?: string;
      };
      if (!tok.access_token) return null;
      if (!hasExplicitOverride) {
        cachedAccessToken = tok.access_token;
        if (tok.refresh_token) cachedRefreshToken = tok.refresh_token;
        await persistUgcTokens({
          accessToken: tok.access_token,
          refreshToken: cachedRefreshToken,
          envRefreshToken: env.UGC_FORMATS_MCP_REFRESH_TOKEN,
        });
      }
      return tok.access_token;
    } catch {
      return null;
    }
  };

  if (hasExplicitOverride) return runRefresh();
  if (inFlightRefresh) return inFlightRefresh;
  inFlightRefresh = runRefresh().finally(() => {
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
  /\b(wet wipes|yellow teeth|bum\b|ass\b|shit|fuck|bitch|dick|pussy|horny|drunk|hangover|acne|pimple|gym fit|boyfriend|girlfriend|ex\b|dating|tinder|skincare|shampoo|makeup)\b/i;

/** Filters out off-topic consumer memes / NSFW hooks riding SaaS brand tags. */
export function isCleanRelevantUgcExample(example: {
  hook?: string | null;
  transcriptExcerpt?: string | null;
}): boolean {
  const combined = `${example.hook ?? ""} ${example.transcriptExcerpt ?? ""}`;
  return !OFF_TOPIC_OR_UNSAFE_UGC_RE.test(combined);
}

/**
 * Analog-brand mapping straight from ugcformats.com/mcp/skill.md so any SaaS,
 * AI, creator, or digital-collectible brand finds real high-reach UGC hits
 * even when its exact product isn't in the 394 indexed brands yet.
 */
export function inferUgcAnalogBrands(briefOrCategory: string): string[] {
  const lower = briefOrCategory.toLowerCase();
  if (/(nft|collectible|drop|mint|token|art|cardano|creator)/i.test(lower)) {
    return ["Whatnot", "Letterboxd", "Canva", "Vinted"];
  }
  if (
    /(ai|marketing|cmo|social|post|content|calendar|copy|video)/i.test(lower)
  ) {
    return ["ChatGPT", "Canva", "Notion", "CapCut"];
  }
  if (/(plan|organize|workflow|productivity|saas|founder|team)/i.test(lower)) {
    return ["Notion", "Structured", "Tiimo", "Canva"];
  }
  return ["ChatGPT", "Canva", "Notion"];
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

/**
 * Queries the official ugcformats.com MCP server over Streamable HTTP using
 * the analog-brand workflow from ugcformats.com/mcp/skill.md (`initialize` ->
 * `search_posts` sorted by reach -> `get_post` for full transcripts).
 *
 * Automatically refreshes expired access tokens when `UGC_FORMATS_MCP_REFRESH_TOKEN`
 * is present, and fires a deduplicated Sentry warning if auth expires so the
 * owner is notified immediately while video generation fails open.
 */
export async function searchLiveUgcFormatsMcp(input: {
  query?: string;
  brands?: readonly string[];
  styles?: readonly string[];
  hookTypes?: readonly string[];
  limit?: number;
  token?: string | null;
  refreshToken?: string | null;
  clientId?: string | null;
}): Promise<UgcLiveExample[]> {
  const env = getEnv();
  if (!input.token?.trim()) {
    await loadPersistedUgcTokens(env.UGC_FORMATS_MCP_REFRESH_TOKEN);
  }
  const token =
    input.token?.trim() || cachedAccessToken || env.UGC_FORMATS_MCP_TOKEN || "";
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

    const searchArgs: Record<string, unknown> = {
      type: "video",
      sort: "reach",
      limit: Math.min(input.limit ?? 4, 6),
      ...(input.brands?.length ? { brands: input.brands } : {}),
      ...(input.query?.trim()
        ? { query: input.query.trim().slice(0, 60) }
        : {}),
      ...(input.styles?.length ? { styles: input.styles } : {}),
      ...(input.hookTypes?.length ? { hook_types: input.hookTypes } : {}),
    };

    const search = await callUgcFormatsMcp({
      token: accessToken,
      sessionId: init.sessionId,
      method: "tools/call",
      params: { name: "search_posts", arguments: searchArgs },
      id: 2,
    });
    if (search.status === 401 || search.status === 403) {
      return {
        unauthorized: true as const,
        status: search.status,
        examples: [],
      };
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

    const examples: UgcLiveExample[] = [];
    for (const row of rows) {
      if (examples.length >= 3) break;
      const checked = mcpPostSchema.safeParse(row);
      if (!checked.success) continue;
      if (!isCleanRelevantUgcExample({ hook: checked.data.hook })) continue;
      let transcript = checked.data.transcript;
      // Open top 2 hits with get_post per ugcformats.com/mcp/skill.md to fetch timed transcripts.
      if (!transcript && examples.length < 2) {
        const opened = await callUgcFormatsMcp({
          token: accessToken,
          sessionId: init.sessionId,
          method: "tools/call",
          params: {
            name: "get_post",
            arguments: { slug: checked.data.slug },
          },
          id: 10 + examples.length,
        }).catch(() => null);
        const detail = opened ? extractMcpJsonText(opened.payload) : null;
        if (detail && typeof detail === "object") {
          const t = (detail as { transcript?: unknown }).transcript;
          if (typeof t === "string" && t.trim()) {
            transcript = t.trim();
          } else if (Array.isArray(t)) {
            transcript = t
              .map((seg) =>
                typeof seg === "string"
                  ? seg
                  : typeof (seg as { text?: unknown })?.text === "string"
                    ? (seg as { text: string }).text
                    : "",
              )
              .filter(Boolean)
              .join(" ");
          }
        }
      }
      if (
        !isCleanRelevantUgcExample({
          hook: checked.data.hook,
          transcriptExcerpt: transcript,
        })
      ) {
        continue;
      }
      examples.push({
        slug: checked.data.slug,
        brand: checked.data.brand ?? checked.data.brand_name ?? "Unknown",
        hook: checked.data.hook ?? checked.data.hook_type ?? "Showcase",
        style: checked.data.style ?? "Talking head",
        ...(checked.data.views !== undefined
          ? { views: checked.data.views }
          : {}),
        ...(checked.data.views_per_follower !== undefined ||
        checked.data.viewsPerFollower !== undefined
          ? {
              viewsPerFollower:
                checked.data.views_per_follower ??
                checked.data.viewsPerFollower,
            }
          : {}),
        url:
          checked.data.url ??
          `https://www.ugcformats.com/posts/${checked.data.slug}`,
        ...(transcript ? { transcriptExcerpt: transcript.slice(0, 320) } : {}),
      });
    }
    return { unauthorized: false as const, status: 200, examples };
  };

  try {
    const first = await runSession(token);
    if (!first.unauthorized) return first.examples;

    const refreshed = await refreshUgcFormatsAccessToken({
      failedAccessToken: token,
      refreshToken: input.refreshToken,
      clientId: input.clientId,
    });
    if (refreshed) {
      const second = await runSession(refreshed);
      if (!second.unauthorized) return second.examples;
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
        input.refreshToken || env.UGC_FORMATS_MCP_REFRESH_TOKEN,
      ),
      reason: `UGC Formats MCP returned HTTP ${first.status} and token refresh failed or was not configured`,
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

  const brands = input.mcpBrands?.length
    ? input.mcpBrands
    : inferUgcAnalogBrands(input.brief);
  const liveExamples = await searchLiveUgcFormatsMcp({
    ...(input.mcpQuery ? { query: input.mcpQuery } : {}),
    brands,
    styles: [picked.style],
    limit: 4,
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
          "Live ugcformats.com reference hits (borrow pacing/hook energy only, never copy brand or text):",
          ...format.liveExamples.map(
            (ex) =>
              `  - ${ex.brand} (${ex.style} / ${ex.hook}${ex.views ? `, ${ex.views.toLocaleString()} views` : ""}${ex.viewsPerFollower ? `, ${Math.round(ex.viewsPerFollower)}x followers` : ""}): ${ex.url}${ex.transcriptExcerpt ? ` | transcript: "${ex.transcriptExcerpt}"` : ""}`,
          ),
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
