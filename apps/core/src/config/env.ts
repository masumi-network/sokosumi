import { z } from "@hono/zod-openapi";
import {
  resolveBetterAuthPublicBaseUrl,
  TURNSTILE_ALWAYS_PASS_SECRET,
} from "@sokosumi/utils";
import { withRelatedProject } from "@vercel/related-projects";
import { v4 as uuidv4 } from "uuid";
import { emitCoreWarning, recordCoreWarning } from "@/lib/evlog";
// The checks below report through Core's logger: started before they run.
import "@/lib/evlog-init";
import { invalidVariables } from "@/config/invalid-variables";
import {
  masumiConfiguration,
  masumiEnvShape,
  PREPROD_MASUMI_WARNING,
} from "@/config/masumi";
import {
  checkNetworkLayout,
  networkLayoutShape,
} from "@/config/network-layout";
import { seoImpactEnvShape } from "@/config/seo-impact-env";
import { failStartup } from "@/lib/startup-failure";

/**
 * A switch read in any case that falls back to its default on a value it
 * does not know, so a typo in it never stops Core from starting.
 */
function tolerantSwitch<const T extends readonly [string, ...string[]]>(
  values: T,
  fallback: T[number],
) {
  return z.preprocess(
    (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
    z.enum(values).catch(fallback),
  );
}

// Blank means unset, so a copied `KEY=` line does not fail startup.
const minimumBuildSchema = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.coerce.number().int().positive().optional(),
);
const optionalTrimmedSecretSchema = z
  .string()
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  });

const seoExecutorIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const seoAnalysisExecutorCapabilities = {
  coworkerId: seoExecutorIdSchema,
  canUsePaidSearchData: z.boolean().default(false),
  canSchedule: z.boolean().default(false),
};
const seoAnalysisExecutorSchema = z.union([
  z
    .object({
      ...seoAnalysisExecutorCapabilities,
      workspaceId: z.uuid(),
      ownerId: seoExecutorIdSchema,
      organizationId: seoExecutorIdSchema.nullable(),
    })
    .strict(),
  z
    .object({
      ...seoAnalysisExecutorCapabilities,
      mode: z.literal("global"),
    })
    .strict(),
]);
const seoAnalysisExecutorEnvSchema = z.preprocess((value) => {
  if (value === "" || value === undefined) return undefined;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}, seoAnalysisExecutorSchema.optional());

const githubAppSlug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]*$/)
  .optional();

/**
 * Environment variables schema for Core API
 * This ensures the app isn't built with invalid env vars.
 */

/** Full emails and `@domain` entries, comma-separated; unset or empty is none. */
const emailAllowlistSchema = z
  .string()
  .default("")
  .transform((value) =>
    value
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  );

const jobFailureNotificationEmailsSchema = z
  .string()
  .default("")
  .transform((value) =>
    value.trim() === "" ? [] : value.split(",").map((email) => email.trim()),
  )
  .pipe(z.array(z.email()));

const baseEnvSchema = z.object({
  NETWORK: z.enum(["Preprod", "Mainnet"]).default("Preprod"),

  // Environment
  NODE_ENV: z
    .enum(["development", "staging", "production"])
    .default("development"),

  // Server
  PORT: z.coerce.number().min(1).max(65535).default(8787),
  HOST: z.string().min(1).optional(),

  // Database
  DATABASE_URL: z.url(),
  ...networkLayoutShape,

  // Task tags use global Jev routing with enforced retention/no-training options.
  TASK_TAG_CLASSIFICATION_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),

  // Enable only after the assigned public worker supports the versioned SEO Task packets.
  // Live Mainnet uses its reviewed registered service by default; false remains an explicit override.
  SEO_ANALYSIS_DISPATCH_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),

  // Operator assertion of a reviewed worker and exact Task context, not remote protocol proof.
  // A shared service requires explicit global mode; Task authority and billing remain per actor.
  // Omit both SEO overrides to use the built-in live Mainnet service. Preview and Preprod stay opt-in.
  SEO_ANALYSIS_EXECUTOR: seoAnalysisExecutorEnvSchema,
  ...seoImpactEnvShape,

  // Native SEO chat allowance per reader and Workspace, reset at 00:00 UTC.
  SEO_CHAT_DAILY_TURN_LIMIT: z.coerce.number().int().positive().default(100),

  // Redis / Vercel KV (optional; resumable UI streams, coworker stream locks)
  REDIS_URL: z.string().optional(),
  KV_URL: z.string().optional(),

  WEB_APP_BASE_URL: z.url().default("http://localhost:3000"),
  // CMO's origin, for links Core writes into CMO notices (SOKD-246).
  CMO_APP_BASE_URL: z.url().default("https://app.cmo.xyz"),

  AD_EVALS_ADMIN_ORGANIZATION_SLUG: z.string().trim().min(1).optional(),
  AD_EVALS_ADMIN_ORGANIZATION_ID: z.string().trim().min(1).optional(),

  // Vercel (optional; Better Auth base URL on Preview)
  VERCEL_ENV: z.enum(["production", "preview", "development"]).optional(),
  VERCEL_URL: z
    .string()
    .transform((val: string) =>
      val.startsWith("https://") ? val : `https://${val}`,
    )
    .pipe(z.url())
    .optional(),
  VERCEL_BRANCH_URL: z
    .string()
    .transform((val: string) =>
      val.startsWith("https://") ? val : `https://${val}`,
    )
    .pipe(z.url())
    .optional(),
  VERCEL_GIT_COMMIT_REF: z.string().optional(),
  VERCEL_PROJECT_PRODUCTION_URL: z
    .string()
    .transform((val: string) =>
      val.startsWith("https://") ? val : `https://${val}`,
    )
    .pipe(z.url())
    .optional(),

  // Better Auth
  BETTER_AUTH_SECRET: z.string().min(1),
  // Shared by Production and Preview so production can hand a preview its
  // Google, Microsoft or X sign-in. Unset, the proxy uses BETTER_AUTH_SECRET,
  // which the two environments no longer share.
  OAUTH_PROXY_SECRET: z.string().min(32).optional(),
  TURNSTILE_SECRET_KEY: z.string().min(1).optional(),
  BETTER_AUTH_URL: z.url(),
  BETTER_AUTH_COOKIE_DOMAIN: z.string().optional(),
  BETTER_AUTH_PROFILE_PICTURE_TIMEOUT: z.coerce
    .number()
    .min(1000)
    .default(1000 * 10), // 10 seconds
  BETTER_AUTH_SESSION_COOKIE_CACHE_MAX_AGE: z.coerce
    .number()
    .min(0)
    .default(60 * 5), // 5 minutes
  BETTER_AUTH_RP_ID: z.string().min(1).default("localhost"),
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  MICROSOFT_CLIENT_ID: z.string().min(1),
  MICROSOFT_CLIENT_SECRET: z.string().min(1),
  X_CLIENT_ID: z.string().trim().optional(),
  X_CLIENT_SECRET: z.string().trim().optional(),
  // Sign in with Claude on CMO.xyz's MCP server (ADR 0097). Off unless both
  // are set; `scripts/setup-claude-sign-in.sh` creates the Console app.
  CLAUDE_SIGN_IN_CLIENT_ID: z.string().trim().optional(),
  CLAUDE_SIGN_IN_CLIENT_SECRET: z.string().trim().optional(),
  RESEND_API_KEY: z.string().min(1),
  RESEND_FROM_EMAIL: z.email().default("noreply@sokosumi.com"),

  // Who may hire Cuso while CMO is invite-only: full emails and `@domain`
  // entries, comma-separated. Unset or empty means nobody may hire.
  CMO_HIRE_ALLOWLIST: emailAllowlistSchema,
  // Testers who may continue a Cuso without a CMO subscription (ADR 0068),
  // in the same form. Unset or empty means nobody.
  CMO_SUBSCRIPTION_SKIP_ALLOWLIST: emailAllowlistSchema,

  // Sokosumi Drive DataTable storing CMO.XYZ waitlist signups, referrals, and VIP invites.
  CMO_WAITLIST_TABLE_ID: z
    .uuid()
    .default("01a111e2-9c09-7180-9552-44161a45e89d"),
  CMO_WEBSITE_BASE_URL: z.url().default("https://www.cmo.xyz"),
  // Polar discount ID applied automatically on monthly plan checkouts for VIP-invited users (100% off first month).
  CMO_VIP_FREE_MONTH_DISCOUNT_ID: z.string().trim().min(1).optional(),
  // Optional one-time Polar product for extra ad credits, separate from monthly plans.
  CMO_AD_POLAR_PRODUCT_ID: z.uuid().optional(),

  // CMO's OAuth client id: only its tokens may write through `/v1/cmo/**`
  // (ADR 0066). Unset refuses every such write.
  CMO_OAUTH_CLIENT_ID: z.string().trim().min(1).optional(),
  // First-party `@cmo-xyz/cli` public PKCE OAuth client id: identifies a human
  // sitting at our own terminal CLI so interactive strategy approval can happen
  // in-terminal while external MCP agents stay bound to ADR 0077 browser links.
  // Auto-provisioned in `oauthClient` on first `/oauth2/authorize` request.
  CMO_CLI_OAUTH_CLIENT_ID: z
    .string()
    .trim()
    .min(1)
    .default("cmo-cli-first-party"),

  // Polar sells CMO plans and Project top-ups (ADR 0068). All three are needed;
  // without them the Polar routes and the Polar webhook answer 503.
  POLAR_ACCESS_TOKEN: z.string().min(1).optional(),
  POLAR_WEBHOOK_SECRET: z.string().min(1).optional(),
  POLAR_ENVIRONMENT: z.enum(["sandbox", "production"]).optional(),

  // Measurement Protocol secret of CMO.xyz's GA4 stream: Polar purchases,
  // refunds and cancellations go to it. Unset sends nothing; production only.
  GA4_MP_API_SECRET: z.string().min(1).optional(),

  // Project newsletters use a separate sending domain from transactional email.
  NEWSLETTER_FROM_DOMAIN: z.hostname().optional(),
  RESEND_NEWSLETTER_WEBHOOK_SECRET: z.string().min(1).optional(),

  // Cuso answers email (ADR 0093, ADR 0094). Mail to `cuso@cmo.xyz`
  // lands in a Resend Inbox, which signs the `inbox.email.received` webhook.
  // The channel needs all three; unset, Cuso does not read or send email.
  RESEND_INBOUND_WEBHOOK_SECRET: z.string().min(1).optional(),
  // The inbox's address, without a display name.
  CUSO_EMAIL_FROM: z.email().optional(),
  // The inbox's id: the webhook names the inbox by id, not by address.
  CUSO_EMAIL_INBOX_ID: z.uuid().optional(),
  // Shared team Mailboxes (ADR 0098). The domain their addresses live on
  // (`cmo.xyz`). Unset turns every Mailbox route and registration off; leave
  // it unset on preview and preprod.
  MAILBOX_DOMAIN: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/)
    .optional(),
  // Writing a new email from a Mailbox, forwarding, replying to all and adding
  // people to a reply. Off stops only that: reading and plain replies go on.
  MAILBOX_COMPOSE_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  /**
   * RSA private key (PEM) that signs Domain Connect apply URLs for the
   * `sokosumi.com`/`newsletter` template. Its public half is published at
   * `_dck1.sokosumi.com`. Unset hides one-click DNS setup.
   */
  DOMAIN_CONNECT_PRIVATE_KEY: z
    .string()
    .optional()
    .transform((value) => {
      const trimmed = value?.trim().replace(/\\n/g, "\n");
      return trimmed ? trimmed : undefined;
    }),

  /**
   * Credits under which a wallet is told it is running low (SOK-932).
   *
   * The same number web draws its low-credit label at
   * (`NEXT_PUBLIC_CREDITS_BUY_BUTTON_THRESHOLD`), so the feed and the sidebar
   * agree about what low means. Zero switches the notification off.
   */
  LOW_CREDITS_THRESHOLD: z.coerce.number().min(0).default(100),

  // Sentry
  SENTRY_DSN: z.url().optional(),
  SENTRY_ENVIRONMENT: z
    .enum(["development", "staging", "production"])
    .optional(),

  // Payment and Registry
  ...masumiEnvShape,

  // OpenRouter
  OPENROUTER_DEFAULT_API_KEY: z.string().startsWith("sk-or-").optional(),
  OPENROUTER_CHAT_API_KEY: z.string().startsWith("sk-or-").optional(),

  // Vercel AI Gateway (project memory runs on the Mistral EU provider only)
  AI_GATEWAY_API_KEY: z.string().min(1).optional(),
  // Optional per-purpose keys that split Gateway spend; each falls back to
  // AI_GATEWAY_API_KEY. See src/lib/ai-gateway-purpose.ts.
  SOKO_BOT_AI_GATEWAY_API_KEY: z.string().min(1).optional(),
  CMO_AI_GATEWAY_API_KEY: z.string().min(1).optional(),
  PROJECT_MEMORY_AI_GATEWAY_API_KEY: z.string().min(1).optional(),
  EVALS_AI_GATEWAY_API_KEY: z.string().min(1).optional(),
  /** Exa search for Cuso's research (search_exa); without it the tool refuses. */
  EXA_API_KEY: z.string().min(1).optional(),
  /**
   * A Meta user access token with Ad Library API access (an identity-verified
   * Meta account on an app with the Ad Library API). Without it the
   * competitor check reads no ads and says so.
   */
  META_AD_LIBRARY_ACCESS_TOKEN: z.string().min(1).optional(),
  /**
   * ScrapeCreators API key for Trend Radar public social polling (TikTok,
   * Instagram, X, LinkedIn, Facebook, YouTube fallback) and transcripts.
   * Optional; without it, social trend providers degrade cleanly.
   */
  SCRAPECREATORS_API_KEY: optionalTrimmedSecretSchema,
  /**
   * Official YouTube Data API v3 key for Trend Radar YouTube polling.
   * Optional; without it, YouTube polling falls back when configured or skips.
   */
  YOUTUBE_DATA_API_KEY: optionalTrimmedSecretSchema,
  /**
   * Optional Apify API token for Trend Radar fallback polling when
   * ScrapeCreators is unconfigured or tripped open.
   */
  APIFY_API_TOKEN: optionalTrimmedSecretSchema,
  /**
   * Soko Bot ids that may write the announcements every user sees (the
   * sidebar card and popup). Comma-separated; empty, no bot has the tools.
   */
  SOKO_BOT_ANNOUNCEMENT_BOT_IDS: z
    .string()
    .default("")
    .transform((value: string) =>
      value.trim() === "" ? [] : value.split(",").map((id) => id.trim()),
    )
    .pipe(z.array(z.uuid())),
  /**
   * Organizations whose workspace has the Fundraising pages and tools
   * (`/v1/fundraising`). Comma-separated organization ids; empty, nobody has
   * them.
   */
  FUNDRAISING_ORGANIZATION_IDS: z
    .string()
    .default("")
    .transform((value: string) =>
      value.trim() === ""
        ? []
        : value
            .split(",")
            .map((id) => id.trim())
            .filter(Boolean),
    ),
  /**
   * The most Fundraising may spend on Exa research per workspace per
   * calendar month, in US dollars. Searches past it are refused with the
   * amount, so a raise never runs up a bill unseen.
   */
  FUNDRAISING_EXA_MONTHLY_CAP_USD: z.coerce.number().min(0).default(25),
  /**
   * A local Chrome or Chromium binary for the CMO site screenshots. Unset,
   * Core downloads the `@sparticuz/chromium-min` pack below (Vercel).
   */
  CHROMIUM_EXECUTABLE_PATH: z.string().min(1).optional(),
  CHROMIUM_EXECUTABLE_URL: z
    .url()
    .default(
      "https://github.com/Sparticuz/chromium/releases/download/v158.0.0/chromium-v158.0.0-pack.x64.tar",
    ),
  /**
   * A local ffmpeg built with libass and libx264, for the talking video edit.
   * Unset, Core downloads its pinned linux-x64 build (Vercel).
   */
  FFMPEG_PATH: z.string().min(1).optional(),
  /** Optional GitHub token for skill installs (raises the anonymous API rate limit). */
  GITHUB_TOKEN: z.string().min(1).optional(),
  /**
   * Judge model (AI Gateway id) for lab runs and eval runs someone starts.
   * The weekly eval run uses the cheaper `WEEKLY_JUDGE_MODEL`
   * (`eval-runs.service.ts`). Production turns are not judged: a turn's
   * quality score comes only from a lab or eval run.
   */
  SOKO_BOT_JUDGE_MODEL: z.string().min(1).default("anthropic/claude-opus-5.5"),
  /**
   * Who runs the judge. `gateway` calls `SOKO_BOT_JUDGE_MODEL` through the AI
   * Gateway. `claude-code` runs the same prompt through the local `claude`
   * CLI on the developer's Claude Code subscription. `chatgpt-plan` runs the
   * same prompt directly on the developer's local ChatGPT plan session
   * (`~/.sokosumi/chatgpt-plan.json`), spending neither AI Gateway budget nor
   * Claude quota. Both local runners are refused on Vercel and are not pinned
   * to the EU as the Gateway judge is. The bots under test keep their own
   * models either way.
   */
  SOKO_BOT_JUDGE_RUNNER: z
    .enum(["gateway", "claude-code", "chatgpt-plan"])
    .default("gateway"),
  /** The `claude --model` value the `claude-code` judge runs on. */
  SOKO_BOT_JUDGE_CLAUDE_CODE_MODEL: z
    .string()
    .min(1)
    .default("claude-opus-5-5"),
  /** The ChatGPT plan model slug the `chatgpt-plan` judge runs on. */
  SOKO_BOT_JUDGE_CHATGPT_PLAN_MODEL: z.string().min(1).default("gpt-6.2-astra"),
  /** Immutable operator-issued preview partition; never accepted from API input. */
  SOKO_BOT_EVALUATION_ALLOWANCE: z.string().min(1).optional(),
  /**
   * Who hears when the daily eval run finds a regression: comma-separated
   * emails. Unset sends nothing; the admin page shows every run either way.
   */
  EVALS_REPORT_EMAILS: z.string().min(1).optional(),
  /**
   * fal.ai key for the Project image studio.
   * The studio cannot reach the provider without it; it degrades to a
   * read-only view rather than failing a page render.
   */
  FAL_KEY: z.string().min(1).optional(),
  /** Automatic studio ad evals are opt-in; PAUSED stops new judge calls. */
  AD_EVALS_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  AD_EVALS_PAUSED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  AD_EVALS_WORKSPACE_DAILY_LIMIT: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(100),
  AD_EVALS_GLOBAL_DAILY_USD: z.coerce
    .number()
    .finite()
    .nonnegative()
    .default(10),
  /**
   * Shared secret the image-studio agent signs its grants with. The agent runs
   * outside Core, so a grant is how it names the acting user; Core still
   * re-checks that user's project access on every call. Without it the agent
   * cannot reach Core at all, which is the safe default.
   */
  IMAGE_STUDIO_AGENT_SECRET: z.string().min(32).optional(),
  PROJECT_MEMORY_MODEL: z
    .string()
    .startsWith("mistral/")
    .default("mistral/mistral-medium-3.5"),
  /**
   * **On by default**, by an explicit product decision. It was off, on the
   * grounds that sending document body text to an external provider should
   * be a decision someone makes rather than a default. That decision has now
   * been made, and it shipped together with the spend controls rather than
   * ahead of them: `PER_WORKSPACE_INPUT_TOKENS_PER_DAY` and
   * `PER_WORKSPACE_USD_PER_DAY` in `lib/files/jev-scheduler.ts`, enforced in
   * the same admission transaction as the per-minute ceilings.
   *
   * Before those existed, the per-minute workspace ceiling sustained for a
   * day was 2,160,000,000 input tokens — 436× a heavy day's real use. A
   * default flipped on without a daily bound is how a surprise invoice
   * happens.
   *
   * Reported usage has **not** been reconciled against the ceilings in
   * `lib/files/jev-request.ts`; that needs live calls we are not authorized
   * to make. Until recently it could not have been done at all, because the
   * ceiling counted only the state and missed the transport envelope — ~686
   * tokens on a relevance call. That was fixed for search, and then an
   * independent review found it was still wrong for **labels**, which is
   * the path this branch rewrote: the envelope charged was a rubric that is
   * never sent, and a 30-label request was under-counted by ~8,300 tokens.
   * Both paths now measure what actually goes on the wire.
   *
   * The honest cost figure to decide from: a label call at the 30-label
   * maximum measures ~11,200 tokens against a 12,000 ceiling. A search
   * relevance call is an order of magnitude smaller.
   *
   * Disabled means Files ranks with deterministic filename and full-text
   * order — the product works, it just does not reorder semantically.
   */
  FILES_JEV_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),

  /**
   * Lets pull Coworkers take @mentions through `sokosumi runtime serve`.
   * Off: their mentions answer that the Coworker is off, no runtime can claim,
   * and running turns are fenced. The one switch Core on-call turns.
   */
  COWORKER_CHAT_RUNTIME_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),

  // First-party Soko Bot control plane and Eve runtime.
  SOKO_BOT_ENABLED: z
    .string()
    .default("false")
    .transform((value) => value.trim().toLowerCase() === "true"),

  /** Platform-wide kill switch for everything Soko Bots start on their own. */
  SOKO_BOT_PROACTIVE_PAUSED: z
    .string()
    .default("false")
    .transform((value) => value.trim().toLowerCase() === "true"),
  /**
   * Store a copy of connected Google and Outlook calendars and read the
   * Calendar from it (ADR 0096), for the accounts in
   * CONNECTED_CALENDAR_SYNC_USER_IDS only. Off until the privacy policy
   * covers it.
   */
  CONNECTED_CALENDAR_SYNC_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  /**
   * User ids whose connected calendars are synced and read from the copy
   * while CONNECTED_CALENDAR_SYNC_ENABLED is on. Comma-separated; empty, no
   * account; `*` alone, every account. Taking an id off (or `*` back to a
   * list) deletes the copies no longer covered on the next sync run.
   */
  CONNECTED_CALENDAR_SYNC_USER_IDS: z
    .string()
    .default("")
    .transform((value: string) => {
      const trimmed = value.trim();
      if (trimmed === "*") return "*" as const;
      return trimmed === "" ? [] : trimmed.split(",").map((id) => id.trim());
    })
    .pipe(
      z.union([
        z.literal("*"),
        z.array(
          z
            .string()
            .min(1)
            .refine((id) => id !== "*", '"*" must stand alone'),
        ),
      ]),
    ),
  /** Composio brokers OAuth for Soko Bot integrations (Gmail, Outlook, …). */
  COMPOSIO_API_KEY: z.string().min(1).optional(),
  COMPOSIO_API_BASE_URL: z.url().optional(),
  /**
   * Signs Composio's trigger webhooks to `POST /v1/webhooks/composio`: the
   * project webhook subscription's secret. Set, it turns on calendar change
   * notifications for synced calendars (ADR 0089); unset, no trigger is
   * made and the webhook does no work.
   */
  COMPOSIO_WEBHOOK_SECRET: optionalTrimmedSecretSchema,
  GITHUB_READ_ONLY_APP_SLUG: githubAppSlug,
  GITHUB_READ_WRITE_APP_SLUG: githubAppSlug,
  COMPOSIO_GITHUB_READ_ONLY_AUTH_CONFIG_ID: z.string().trim().min(1).optional(),
  COMPOSIO_GITHUB_READ_WRITE_AUTH_CONFIG_ID: z
    .string()
    .trim()
    .min(1)
    .optional(),
  COMPOSIO_X_AUTH_CONFIG_ID: z.string().min(1).optional(),
  ZERNIO_API_KEY: z.string().trim().min(1).optional(),
  COMPOSIO_TIKTOK_AUTH_CONFIG_ID: z.string().min(1).optional(),
  COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID: z.string().min(1).optional(),
  COMPOSIO_LINKEDIN_AUTH_CONFIG_ID: z.string().min(1).optional(),
  COMPOSIO_FACEBOOK_AUTH_CONFIG_ID: z.string().min(1).optional(),
  COMPOSIO_YOUTUBE_AUTH_CONFIG_ID: z.string().min(1).optional(),
  COMPOSIO_GOOGLEADS_AUTH_CONFIG_ID: z.string().min(1).optional(),
  COMPOSIO_METAADS_AUTH_CONFIG_ID: z.string().min(1).optional(),
  /** Platform-wide DataForSEO connection used for Ads market lookups. */
  COMPOSIO_DATAFORSEO_CONNECTED_ACCOUNT_ID: z.string().min(1).optional(),
  /**
   * Where the agent loop runs. `sandbox`: each bot's own Vercel Sandbox, with
   * the web, a shell and a persistent workspace. `in-process`: inside Core,
   * Sokosumi tools only (preview evaluation runs always use it).
   */
  SOKO_BOT_RUNTIME_ADAPTER: z
    .enum(["in-memory", "in-process", "sandbox"])
    .default("sandbox"),
  /**
   * Public base URL sandboxes call Core on. Defaults to the deployment's own
   * URL; set it locally to a tunnel, since a sandbox cannot reach localhost.
   */
  SOKO_BOT_RUNTIME_PUBLIC_URL: z.url().optional(),
  /**
   * Explicit Vercel credentials for creating sandboxes. On Vercel the
   * function's OIDC token is used instead; locally all three are needed.
   */
  VERCEL_SANDBOX_TOKEN: z.string().min(1).optional(),
  VERCEL_SANDBOX_TEAM_ID: z.string().min(1).optional(),
  VERCEL_SANDBOX_PROJECT_ID: z.string().min(1).optional(),
  /**
   * CMO Creative Sandbox Harness v1: generates flagship calendar visuals and
   * on-demand chat graphics via a 2-option coding-agent loop + offline renderer.
   * Disabled by default for safe gated rollout.
   */
  CMO_CREATIVE_HARNESS_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  /**
   * Which calendar pieces Core writes and designs together in the Piece
   * Harness (copy and visual in one agent loop, poster archetypes, mechanical
   * audit). Read through `cmoPieceHarnessMode`:
   * - `off`: none.
   * - `flagship`: Creative Sandbox Harness v1 only, visuals for up to
   *   `CMO_CREATIVE_HARNESS_MAX_PER_MONTH` single X, LinkedIn and Instagram
   *   images; the words stay the month writer's.
   * - `stills_and_decks`: every single-frame still, meme and carousel, with no
   *   monthly cap (credits and `CMO_CREATIVE_HARNESS_MAX_USD` bound the spend).
   * - `all`: as `stills_and_decks` today; video modes join it later.
   * Unset, it follows `CMO_CREATIVE_HARNESS_ENABLED`: `true` means
   * `stills_and_decks`, `false` means `off`.
   */
  CMO_PIECE_HARNESS_MODE: z
    .enum(["off", "flagship", "stills_and_decks", "all"])
    .optional(),
  /**
   * Pre-built Vercel Sandbox snapshot with Chromium for credential-free HTML/SVG
   * rendering. Unset falls back to Core's local/serverless headless Chromium.
   */
  CMO_CREATIVE_RENDER_SNAPSHOT_ID: optionalTrimmedSecretSchema,
  /** Hard per-job AI Gateway spend ceiling in USD for one creative harness run. */
  CMO_CREATIVE_HARNESS_MAX_USD: z.coerce
    .number()
    .finite()
    .positive()
    .max(2)
    .default(0.85),
  /**
   * The weekly CMO commercial (30 s, 16:9) as a launch film: a six-part
   * script, fast-cut scenes drawn in HTML and no captions
   * (`lib/image-studio/launch-film.ts`). `off` makes every commercial the
   * ordinary edit, which is also what a film falls back to at any failure.
   * Off unless a deployment turns it on.
   */
  CMO_LAUNCH_FILM: z.enum(["on", "off"]).default("off"),
  /**
   * Hard AI Gateway spend ceiling in USD for one launch film's script and
   * director. At the cap the film is rendered from the scenes it has, or the
   * commercial is cut the ordinary way. Not charged to the owner.
   */
  CMO_LAUNCH_FILM_MAX_USD: z.coerce
    .number()
    .finite()
    .positive()
    .max(10)
    .default(5),
  /**
   * `on` gives videos their designed sound: a launch film's music is asked
   * for at a fixed tempo, laid on the cuts, shaped to the film's parts and
   * joined by made sounds (`lib/image-studio/launch-film-music.ts`), and a
   * Project's Reels rotate through music made for its brand. `off` is the
   * music as it was: one fixed bed per Project and a plain mix.
   */
  CMO_VIDEO_MUSIC: tolerantSwitch(["on", "off"], "on"),
  /**
   * The music model of a launch film, while `CMO_VIDEO_MUSIC` is on.
   * `lyria` (the default) asks the model every other video uses for one
   * punchy 120 BPM clip ($0.10). `structured` opts in to a score written to
   * the film's own parts by a model that follows a section plan
   * (`lib/image-studio/launch-film-score.ts`, about $0.30 a film, never
   * charged to the owner beyond the commercial's quote), pending a
   * multi-brand comparison. A score that is refused or fails is replaced by
   * the Lyria clip.
   */
  CMO_LAUNCH_FILM_MUSIC: tolerantSwitch(["structured", "lyria"], "lyria"),
  /** Maximum flagship calendar pieces routed to the creative harness per month. */
  CMO_CREATIVE_HARNESS_MAX_PER_MONTH: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(12),
  SOKO_BOT_CREDITS_PER_USD: z.coerce.number().positive().default(100),
  SOKO_BOT_MIN_TURN_CREDITS: z.coerce.number().positive().default(0.1),
  /**
   * Most credits Soko Bot x402 calls may charge one workspace in any 24 hours,
   * member-asked turns included. 500 credits is $5 at 100 credits per USD.
   */
  SOKO_BOT_X402_DAILY_CREDITS: z.coerce.number().positive().default(500),
  /**
   * Workspaces whose Soko Bot may find and pay x402 resources, comma
   * separated. Empty (the default) turns x402 off for every bot; `*` turns it
   * on for every workspace except the eval lanes.
   */
  SOKO_BOT_X402_WORKSPACE_IDS: z
    .string()
    .default("")
    .transform((value: string) =>
      value.trim() === "" ? [] : value.split(",").map((id) => id.trim()),
    )
    .pipe(z.array(z.string().min(1))),
  /**
   * Automatic guest research before the daily stand-up (Contacts web
   * enrichment and one x402 call, within each owner's per-brief budget).
   * `off` stops it for every bot; the owner's own setting applies on `on`.
   */
  SOKO_BOT_MEETING_RESEARCH: z.enum(["on", "off"]).default("on"),
  /** Most credits one hire may commit on a turn no owner asked for. */
  SOKO_BOT_UNATTENDED_MAX_HIRE_CREDITS: z.coerce
    .number()
    .positive()
    .default(50),
  /**
   * Local behaviour lab only: any Gateway model may run the agent without EU
   * pinning. Ignored on every Vercel deployment (see `model-policy.ts`).
   */
  SOKO_BOT_LAB_GLOBAL_MODELS: z.enum(["true", "false"]).optional(),

  // Internal cron authentication
  CRON_SECRET: z.string().optional(),
  STRIPE_SECRET_KEY: z.string().min(1),

  // Stripe subscription products (per-seat credits live in product metadata)
  STRIPE_STARTER_SUBSCRIPTION_PRODUCT_ID: z.string().min(1),
  STRIPE_STANDARD_SUBSCRIPTION_PRODUCT_ID: z.string().min(1),
  STRIPE_PRO_SUBSCRIPTION_PRODUCT_ID: z.string().min(1),

  // Stripe one-time credit top-up product (invoice.paid credit engine)
  STRIPE_CREDIT_PRODUCT_ID: z.string().min(1),

  // Credits granted to new users on signup (direct DB bucket, not Stripe)
  SIGNUP_BONUS_CREDITS: z.coerce.number().int().positive().default(3000),
  SIGNUP_BONUS_TTL_DAYS: z.coerce.number().int().positive().default(30),

  // Signing secret for Stripe webhooks (POST /auth/stripe/webhook). Stripe Dashboard
  // should send all events here; billing events are handled from auth onEvent.
  STRIPE_WEBHOOK_SECRET: z.string().min(1),

  // Sync lock configuration
  LOCK_TIMEOUT: z.coerce
    .number()
    .min(1 * 60 * 1000)
    .default(5 * 60 * 1000),
  LOCK_TIMEOUT_BUFFER: z.coerce
    .number()
    .min(1000)
    .default(1000 * 25),
  INSTANCE_ID: z.string().min(1).default(uuidv4()),
  SHOW_AGENTS_BY_DEFAULT: z
    .string()
    .default("false")
    .transform((val: string) => val.trim().toLowerCase() === "true"),
  MAINTENANCE_MODE: z
    .string()
    .default("false")
    .transform((val: string) => val.trim().toLowerCase() === "true"),
  /**
   * Oldest macOS build `/v1` still serves; older builds get 426
   * `client_update_required` (ADR 0053). Unset: no minimum.
   */
  MACOS_MINIMUM_BUILD: minimumBuildSchema,

  // Vercel Blob Storage
  BLOB_READ_WRITE_TOKEN: z.string().min(1).optional(),
  /**
   * Masumi DESIGN.md API (the same service Web uses for brand DESIGN.md).
   * CMO onboarding generates the brand's DESIGN.md with it when set; without
   * it Cuso reads the logo, colours and fonts from the site directly.
   */
  MASUMI_DESIGN_MD_API_KEY: z.string().min(1).optional(),
  MASUMI_DESIGN_MD_API_URL: z
    .string()
    .url()
    .default("https://www.masumi.network/api/v1"),
  /**
   * Read-write token for the image studio's **own, private-access** Blob
   * store. Deliberately separate from `BLOB_READ_WRITE_TOKEN`.
   *
   * `BLOB_READ_WRITE_TOKEN` names the shared store that project files,
   * DESIGN.md, avatars and user uploads write to, and that store is created
   * with `access: "public"` — every object in it is retrievable by anyone who
   * has its URL, with no credential. Generated images are project assets and
   * must not be in it. Vercel fixes public-or-private per *store*, not per
   * object, so the only way to store them privately is a second store created
   * with `--access private`, which is what this token addresses.
   *
   * Absent, the studio refuses to generate rather than falling back to the
   * shared public store: see `requireStudioBlobToken` in
   * `services/image-studio-jobs.service.ts`.
   */
  IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: z.string().min(1).optional(),
  /**
   * Local eval runs only (ignored on Vercel and when the token above is set):
   * a directory that stands in for the studio's private store, so the owner
   * benchmark can make and read images on a laptop.
   */
  EVAL_LOCAL_STUDIO_STORE_DIR: z.string().min(1).optional(),
  /**
   * Read-write token for the **private-access** Blob store data rooms keep
   * their files in, for the same reason the image studio has its own: the
   * shared Drive store is public, and only a private store makes taking
   * someone's access away final. Absent, a folder cannot become a data room.
   * See `lib/drive-blob.ts`.
   */
  DATA_ROOM_BLOB_READ_WRITE_TOKEN: z.string().min(1).optional(),
  /**
   * The private reference library store: old ads, posters and covers Cuso
   * takes a style from (`services/reference-library.service.ts`). Unset, his
   * pictures are made from the brand's own pictures only.
   */
  REFERENCE_LIBRARY_READ_WRITE_TOKEN: z.string().min(1).optional(),
  /**
   * Ed25519 public key (PEM) used to verify Blob `onUploadCompleted` webhooks
   * for presigned client uploads. Required for task-file auto-registration.
   * @see https://vercel.com/docs/vercel-blob/vercel-signed-urls
   */
  BLOB_WEBHOOK_PUBLIC_KEY: z
    .string()
    .optional()
    .transform((value) => {
      const trimmed = value?.trim();
      return trimmed ? trimmed : undefined;
    }),
  /**
   * Optional public base URL for Blob completion callbacks (e.g. ngrok in
   * local dev). When unset, Core uses {@link getBetterAuthPublicBaseUrl}.
   */
  VERCEL_BLOB_CALLBACK_URL: z
    .string()
    .optional()
    .transform((value) => {
      const trimmed = value?.trim();
      return trimmed ? trimmed : undefined;
    })
    .pipe(z.url().optional()),

  // Ably
  ABLY_PUBLISH_ONLY_KEY: z.string().min(1),
  /** Subscribe-only key used to mint client TokenRequests (SOK-741). */
  ABLY_SUBSCRIBE_ONLY_KEY: z.string().min(1),
  ABLY_PUSH_ADMIN_KEY: z.string().min(1).optional(),

  // Optional outbound webhooks
  WEBHOOK_USER_CREATED: z.url().optional(),
  WEBHOOK_USER_UPDATED: z.url().optional(),
  WEBHOOK_ACCOUNT_CREATED: z.url().optional(),

  // Job failure notifications
  JOB_FAILURE_NOTIFICATION_EMAILS: jobFailureNotificationEmailsSchema,
  JOB_FAILURE_WEBHOOK_URL: z.url().optional(),
  PREPROD_JOB_FAILURE_NOTIFICATION_EMAILS: jobFailureNotificationEmailsSchema,
  PREPROD_JOB_FAILURE_WEBHOOK_URL: z.url().optional(),

  // Omi Beta (private voice capture integration)
  OMI_API_KEY: optionalTrimmedSecretSchema,
  OMI_WEBHOOK_SECRET: optionalTrimmedSecretSchema,
});

function isDeployedEnvironment(value: z.infer<typeof baseEnvSchema>): boolean {
  return (
    value.NODE_ENV === "production" ||
    value.VERCEL_ENV === "production" ||
    value.VERCEL_ENV === "preview"
  );
}

/**
 * A deployed environment serving real users, as opposed to a preview.
 *
 * Previews are throwaway and are the one deployment where Cloudflare's test
 * keys are a reasonable choice — they let an agent drive the sign-in form
 * without answering a human check. Production has no such excuse.
 *
 * On Vercel, `NODE_ENV` is "production" for every deployment, previews
 * included, so it cannot tell the two apart and `VERCEL_ENV` is the only
 * honest signal. Reading both with `||` made every preview a production one,
 * which killed the very case the paragraph above describes: a preview holding
 * the always-passes secret exited at boot, so every route answered
 * FUNCTION_INVOCATION_FAILED instead of warning.
 *
 * Off Vercel there is no `VERCEL_ENV`, and `NODE_ENV` is the only signal
 * there is.
 */
export function isProductionEnvironment(
  value: Pick<z.infer<typeof baseEnvSchema>, "VERCEL_ENV" | "NODE_ENV">,
): boolean {
  if (value.VERCEL_ENV) {
    return value.VERCEL_ENV === "production";
  }
  return value.NODE_ENV === "production";
}

const envSchema = baseEnvSchema.superRefine((value, context) => {
  checkNetworkLayout(value, context);
  if (isProductionEnvironment(value)) {
    for (const name of masumiConfiguration(value, "mainnet").missing ?? []) {
      context.addIssue({
        code: "custom",
        path: [name],
        message:
          "Mainnet payment and registry configuration is required in production",
      });
    }
  }
  if (!value.SOKO_BOT_ENABLED) return;
  // A deployed environment needs a runtime that actually runs turns.
  if (!isDeployedEnvironment(value)) return;
  if (value.SOKO_BOT_RUNTIME_ADAPTER === "in-memory") {
    context.addIssue({
      code: "custom",
      path: ["SOKO_BOT_RUNTIME_ADAPTER"],
      message:
        "SOKO_BOT_RUNTIME_ADAPTER must be sandbox or in-process when Soko Bot is enabled in a deployed environment",
    });
  }
});

export type EnvConfig = z.infer<typeof envSchema> & {
  configuredNetwork?: "Preprod" | "Mainnet";
  missingPreprodMasumiVariables?: string[];
};

let envConfig: EnvConfig | null = null;

const PREVIEW_DOMAIN = "preview.sokosumi.com";

function getWebRelatedProjectName(network: EnvConfig["NETWORK"]): string {
  return network === "Preprod"
    ? "sokosumi-app-preprod"
    : "sokosumi-app-mainnet";
}

function sanitizePreviewBranchSegment(value: string): string | undefined {
  let normalized = "";
  let previousWasSeparator = false;

  for (const character of value.toLowerCase()) {
    const isAlphaNumeric =
      (character >= "a" && character <= "z") ||
      (character >= "0" && character <= "9");

    if (isAlphaNumeric) {
      normalized += character;
      previousWasSeparator = false;
      continue;
    }

    if (normalized === "" || previousWasSeparator) {
      continue;
    }

    normalized += "-";
    previousWasSeparator = true;
  }

  if (normalized.endsWith("-")) {
    normalized = normalized.slice(0, -1);
  }

  return normalized || undefined;
}

export interface ResolveWebRelatedProjectFallbackHostParams {
  configuredWebAppBaseUrl: string;
  network: EnvConfig["NETWORK"];
  vercelEnv?: string;
  vercelGitCommitRef?: string;
}

export function resolveWebRelatedProjectFallbackHost(
  params: ResolveWebRelatedProjectFallbackHostParams,
): string {
  if (params.vercelEnv === "preview") {
    const branchSegment = sanitizePreviewBranchSegment(
      params.vercelGitCommitRef ?? "",
    );

    if (branchSegment) {
      return `https://${getWebRelatedProjectName(
        params.network,
      )}-git-${branchSegment}.${PREVIEW_DOMAIN}`;
    }
  }

  return params.configuredWebAppBaseUrl;
}

export function validateEnv(): EnvConfig {
  const hasConfiguredNetwork = process.env.NETWORK !== undefined;
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    // Outside any request, so its own event, sent to Sentry before Core
    // stops. Names, codes and messages only, never a value.
    failStartup(
      { operation: "env_validation" },
      {
        message: "Core cannot start, because environment variables are invalid",
        why: "One or more environment variables are missing or fail Core's checks",
        fix: "Set each variable in invalidVariables to a valid value (apps/core/.env.example lists them), then start Core again.",
      },
      { invalidVariables: invalidVariables(result.error.issues, process.env) },
    );
  }

  const config: EnvConfig = result.data;
  if (hasConfiguredNetwork) {
    config.configuredNetwork = result.data.NETWORK;
  }
  if (config.NETWORK_PREPROD_ENABLED && isProductionEnvironment(config)) {
    const { missing } = masumiConfiguration(result.data, "preprod");
    if (missing) {
      emitCoreWarning(
        { operation: "masumi_configuration", missingVariables: missing },
        {
          message: PREPROD_MASUMI_WARNING,
          why: "Preprod was enabled without valid payment and registry settings",
          fix: "Set the listed Preprod variables and restart Core.",
        },
      );
      config.missingPreprodMasumiVariables = missing;
      config.NETWORK_PREPROD_ENABLED = false;
    }
  }

  if (!result.data.TURNSTILE_SECRET_KEY && isDeployedEnvironment(result.data)) {
    emitCoreWarning(
      { operation: "env_validation", envVariable: "TURNSTILE_SECRET_KEY" },
      {
        message:
          "Turnstile captcha verification is off in a deployed environment",
        why: "TURNSTILE_SECRET_KEY is unset, so the auth email endpoints are unprotected from spam",
        fix: "Set TURNSTILE_SECRET_KEY to the secret key from the Cloudflare Turnstile dashboard.",
      },
    );
  }

  // Worse than unset, and quieter about it: siteverify succeeds for ANY token,
  // forged ones included, so the endpoints look protected while they are not.
  // Every local checkout now carries this secret, which is exactly how it ends
  // up pasted into a deployment.
  //
  // Production refuses to boot rather than warn. An unset secret is honestly
  // off and its warning is proportionate; this one serves a captcha that
  // passes everything, and a warning in a build log is not read by anyone.
  // Previews keep the warning: a test key is a defensible choice there, since
  // it lets an agent drive sign-in without answering a human check.
  if (result.data.TURNSTILE_SECRET_KEY === TURNSTILE_ALWAYS_PASS_SECRET) {
    if (isProductionEnvironment(result.data)) {
      failStartup(
        { operation: "env_validation", envVariable: "TURNSTILE_SECRET_KEY" },
        {
          message:
            "Core cannot start in production with Turnstile's testing secret",
          why: "TURNSTILE_SECRET_KEY is Cloudflare's published always-passes testing secret. In production this accepts every captcha token, including forged ones, while the auth endpoints appear protected.",
          fix: "Set TURNSTILE_SECRET_KEY to a real secret from the Cloudflare Turnstile dashboard.",
        },
      );
    }

    if (isDeployedEnvironment(result.data)) {
      emitCoreWarning(
        { operation: "env_validation", envVariable: "TURNSTILE_SECRET_KEY" },
        {
          message: "Turnstile accepts every captcha token in this preview",
          why: "TURNSTILE_SECRET_KEY is Cloudflare's published always-passes testing secret, so captcha verification accepts every token, including forged ones",
          fix: "Nothing, if the preview is meant for driving sign-in without a human check; otherwise set TURNSTILE_SECRET_KEY to a real secret from the Cloudflare Turnstile dashboard.",
        },
      );
    }
  }

  return config;
}

export function getEnv(): EnvConfig {
  if (!envConfig) {
    envConfig = validateEnv();
  }
  return envConfig;
}

/**
 * Web app base URL (used for Better Auth trusted origin, redirects, and links).
 * On Vercel, uses the related web project deployment URL when core's
 * relatedProjects point to the web app; otherwise uses WEB_APP_BASE_URL.
 */
export function getWebAppBaseUrl(): string {
  const env = getEnv();
  return withRelatedProject({
    projectName: getWebRelatedProjectName(env.NETWORK),
    defaultHost: resolveWebRelatedProjectFallbackHost({
      configuredWebAppBaseUrl: env.WEB_APP_BASE_URL,
      network: env.NETWORK,
      vercelEnv: env.VERCEL_ENV,
      vercelGitCommitRef: env.VERCEL_GIT_COMMIT_REF,
    }),
  });
}

/**
 * Public Better Auth base URL (Core deployment). On Vercel Preview, prefers
 * `VERCEL_BRANCH_URL` (stable branch alias; with Preview Deployment Suffix
 * this is already on `*.preview.sokosumi.com`) over `VERCEL_URL`. When only
 * one of those is on a `*.sokosumi.com` host, that one wins regardless of
 * order. Falls back to `BETTER_AUTH_URL`. On Vercel Production, prefers
 * `VERCEL_PROJECT_PRODUCTION_URL` when set, then `BETTER_AUTH_URL`.
 */
export function getBetterAuthPublicBaseUrl(): string {
  const env = getEnv();

  if (
    env.VERCEL_ENV === "preview" &&
    !env.VERCEL_BRANCH_URL &&
    !env.VERCEL_URL
  ) {
    // At startup and inside requests: on the request's event when there is one.
    recordCoreWarning(
      { operation: "better_auth_base_url", envVariable: "BETTER_AUTH_URL" },
      {
        message:
          "Better Auth on this preview uses BETTER_AUTH_URL as its base URL",
        why: "VERCEL_BRANCH_URL and VERCEL_URL are unset, so email links may point at the wrong host",
        fix: "Check that Vercel exposes system environment variables to this project, or set BETTER_AUTH_URL to this preview's URL.",
      },
    );
  }

  return resolveBetterAuthPublicBaseUrl({
    vercelEnv: env.VERCEL_ENV,
    vercelUrl: env.VERCEL_URL,
    vercelBranchUrl: env.VERCEL_BRANCH_URL,
    vercelProductionUrl: env.VERCEL_PROJECT_PRODUCTION_URL,
    fallbackUrl: env.BETTER_AUTH_URL,
  });
}

/**
 * Canonical Better Auth production URL used by OAuth proxying. This always
 * points at the production host, never a preview deployment.
 */
export function getBetterAuthProductionUrl(): string {
  const env = getEnv();

  return (env.VERCEL_PROJECT_PRODUCTION_URL || env.BETTER_AUTH_URL).replace(
    /\/+$/,
    "",
  );
}
