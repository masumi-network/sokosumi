import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  isSokoBotEmailProvider,
  type SokoBotIntegrationProvider,
} from "@sokosumi/soko-bot";
import { getComposio, record } from "@/clients/composio.client";
import { adProviderForToolkit } from "@/config/ads-providers";
import { getEnv } from "@/config/env";
import { evalWorldWorkspace } from "@/lib/evals/eval-world-context";
import {
  compactGitHubToolResult,
  normalizeGitHubSearchArgs,
} from "@/lib/soko-bot/github-tool-compact";
import {
  EvalWorldRefusal,
  isEvalIntegrationAccount,
  isEvalIntegrationToolReadOnly,
  listEvalIntegrationTools,
  runEvalIntegrationTool,
} from "@/services/evals/eval-integration-world";

import {
  GithubToolRefusedError,
  githubToolPolicy,
  isGithubReadTool,
} from "./soko-bot-github.service";

/** The account and its actual Composio execution identity, independent of UI. */
export interface ComposioIntegrationAccount {
  provider: SokoBotIntegrationProvider;
  composioAccountId: string;
  entityId?: string;
  sokoBotId?: string;
}

function missingEntity(): never {
  throw new SokoBotIntegrationError(
    "The connected account has no execution identity",
    "IDENTITY_MISMATCH",
  );
}

export class SokoBotIntegrationError extends Error {
  constructor(
    message: string,
    readonly kind:
      | "IDENTITY_MISMATCH"
      | "NOT_CONFIGURED"
      | "NOT_FOUND"
      | "UNKNOWN_PROVIDER"
      | "UPSTREAM" = "UPSTREAM",
    /** The Composio call and its HTTP status, for logs that must not carry the message. */
    readonly details: {
      operation?: string;
      status?: number;
      connectionReason?: ConnectionReason;
    } = {},
  ) {
    super(message);
  }
}

/** Composio "user id": one identity per bot so accounts never cross bots. */
export function composioEntityId(sokoBotId: string): string {
  return `sokobot:${sokoBotId}`;
}

async function isComposioMissingResource(error: unknown): Promise<boolean> {
  const { ComposioToolNotFoundError, ComposioToolkitNotFoundError } =
    await import("@composio/core");
  return (
    error instanceof ComposioToolNotFoundError ||
    error instanceof ComposioToolkitNotFoundError
  );
}

/** Any failure talking to Composio surfaces with its message instead of a 500. */
export async function withComposio<T>(
  what: string,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof SokoBotIntegrationError) throw error;
    const raw = error instanceof Error ? error.message : String(error);
    // The SDK embeds the API's JSON body; keep only its message.
    const json = raw.match(/\{.*\}$/s);
    let message = raw;
    if (json) {
      try {
        const parsed = JSON.parse(json[0]) as { error?: { message?: string } };
        if (parsed.error?.message) message = parsed.error.message;
      } catch {
        // Not JSON after all; keep the raw text.
      }
    }
    const status = (error as { status?: unknown } | null)?.status;
    throw new SokoBotIntegrationError(
      `Composio (${what}): ${message}`,
      (await isComposioMissingResource(error)) ? "NOT_FOUND" : "UPSTREAM",
      {
        operation: what,
        ...(typeof status === "number" ? { status } : {}),
      },
    );
  }
}

export async function requireComposio() {
  const composio = await getComposio();
  if (!composio) {
    throw new SokoBotIntegrationError(
      "Integrations are not configured on this environment",
      "NOT_CONFIGURED",
    );
  }
  return composio;
}

export interface SokoBotIntegrationTool {
  slug: string;
  name: string;
  description: string | null;
  inputSchema: unknown;
  /** Composio marks it as only looking things up. */
  readOnly: boolean;
}

const READ_ONLY_TAG = "readOnlyHint";

/**
 * Why a bot may not use this toolkit (or tool) directly: ads go through the
 * Project's ad account, never a connection of the bot's own. Null when allowed.
 */
export function adToolkitRefusal(
  providerId: string,
  tool?: string,
): string | null {
  // A tool slug is `{TOOLKIT}_{ACTION}`, so its prefix names the toolkit.
  const provider =
    adProviderForToolkit(providerId) ??
    (tool ? adProviderForToolkit(tool.trim().split("_")[0]) : undefined);
  return provider
    ? `${provider.name} is used through the Project's ad account: start with list_ad_accounts and use the ad tools`
    : null;
}

/**
 * Read tools a query about their subject always lists first. Composio's search
 * returns a tool only when it has every word of the query, and at most `limit`
 * of a toolkit's hundreds, so "pull request merged list repository" found
 * nothing on GitHub. Slugs are checked against Composio's toolkit.
 */
const PINNED_READ_TOOLS: Record<string, { subject: RegExp; slugs: string[] }> =
  {
    github: {
      subject: /\b(pull|prs?|merged?)\b/i,
      slugs: [
        "GITHUB_LIST_PULL_REQUESTS",
        "GITHUB_FIND_PULL_REQUESTS",
        "GITHUB_GET_A_PULL_REQUEST",
      ],
    },
  };

function pinnedReadToolSlugs(providerId: string, query?: string): string[] {
  const pinned = PINNED_READ_TOOLS[providerId];
  return pinned && query && pinned.subject.test(query) ? pinned.slugs : [];
}

const FILLER_WORDS = new Set([
  "all",
  "and",
  "any",
  "for",
  "from",
  "into",
  "my",
  "the",
  "their",
  "this",
  "with",
  "your",
]);
/** Words a per-word search runs, at most this many. */
const MAX_SEARCH_WORDS = 4;

/** The query's words worth searching alone: no filler, no duplicates. */
export function searchWords(query?: string): string[] {
  const words = (query ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2 && !FILLER_WORDS.has(word));
  return [...new Set(words)].slice(0, MAX_SEARCH_WORDS);
}

/** One list from per-word searches: most words matched first, then search order. */
export function rankByWords<T extends { slug: string }>(
  results: readonly (readonly T[])[],
): T[] {
  const hits = new Map<string, { tool: T; words: number; first: number }>();
  results.forEach((tools, wordIndex) => {
    tools.forEach((tool, position) => {
      const seen = hits.get(tool.slug);
      if (seen) seen.words += 1;
      else
        hits.set(tool.slug, {
          tool,
          words: 1,
          first: wordIndex * 1_000 + position,
        });
    });
  });
  return [...hits.values()]
    .sort((a, b) => b.words - a.words || a.first - b.first)
    .map((hit) => hit.tool);
}

/** Tool descriptors of one toolkit, optionally narrowed by intent words. */
export async function listIntegrationTools(
  integration: ComposioIntegrationAccount,
  options: { query?: string; limit: number },
): Promise<SokoBotIntegrationTool[]> {
  const refusal = adToolkitRefusal(integration.provider.id);
  if (refusal) throw new SokoBotIntegrationError(refusal);
  if (inEvalWorld(integration))
    return listEvalIntegrationTools(integration.provider.id, options);
  const github =
    integration.provider.id === "github"
      ? await githubToolPolicy(
          integration.composioAccountId,
          integration.sokoBotId,
        )
      : undefined;
  const composio = await requireComposio();
  const query = options.query?.trim() || undefined;
  const pinnedSlugs = pinnedReadToolSlugs(integration.provider.id, query);
  const search = async (words?: string) => {
    const tools = await composio.tools.getRawComposioTools(
      github && !words
        ? { tools: github.tools }
        : {
            toolkits: [integration.provider.id],
            search: words,
            limit: github ? 100 : options.limit,
          },
    );
    return github ? tools.filter((tool) => github.allows(tool.slug)) : tools;
  };
  const [pinned, exact] = await withComposio("list tools", () =>
    Promise.all([
      pinnedSlugs.length
        ? // A slug Composio renamed must not take the search down with it.
          composio.tools
            .getRawComposioTools({ tools: pinnedSlugs })
            .catch(() => [])
        : [],
      search(query),
    ]),
  );
  // Composio returns a tool only when it has every word of the query, so the
  // bot's own phrasing ("mark all read") found nothing and it searched again
  // and again. A miss is searched word by word instead, the tools with the
  // most of the words first.
  const words = searchWords(query);
  const found =
    exact.length || words.length < 2
      ? exact
      : rankByWords(
          await withComposio("list tools", () =>
            Promise.all(words.map((word) => search(word))),
          ),
        );
  const first = pinnedSlugs.flatMap(
    (slug) =>
      pinned.find(
        (tool) =>
          tool.slug === slug &&
          (!github || github.allows(slug)) &&
          tool.tags?.includes(READ_ONLY_TAG),
      ) ?? [],
  );
  const tools = [
    ...first,
    ...found.filter((tool) => !first.some((pin) => pin.slug === tool.slug)),
  ].slice(0, options.limit);
  return tools.map((tool) => ({
    slug: tool.slug,
    name: tool.name,
    description: tool.description ?? null,
    inputSchema: tool.inputParameters ?? null,
    readOnly:
      (!github || isGithubReadTool(tool.slug)) &&
      (tool.tags?.includes(READ_ONLY_TAG) ?? false),
  }));
}

/**
 * Toolkit tools a Soko Bot tool replaces: it does the whole job in one call
 * and its result is a receipt, where a generic run is never proof and the
 * owner hears "I couldn't confirm".
 */
const NATIVE_REPLACEMENTS: Record<string, string> = {
  SLACK_SET_READ_CURSOR_IN_A_CONVERSATION:
    "Marking Slack read goes through update_emails with provider slack (find it with find_tool if it is not in your tools): all: true marks every conversation the owner is in read in one call and returns Slack's counts; messageIds from search_inbox mark only those conversations.",
};
const SLACK_MARK_READ_QUERY = /\b(mark|marks|marking|unread|read)\b/i;

/** Why a toolkit tool must not run: a Soko Bot tool does it. Null otherwise. */
export function nativeToolRefusal(tool: string): string | null {
  return NATIVE_REPLACEMENTS[tool.trim().toUpperCase()] ?? null;
}

/** An empty search once read to a bot as "the account has no such tool". */
export function integrationToolSearchResult(
  tools: SokoBotIntegrationTool[],
  query?: string,
  provider?: string,
): { tools: SokoBotIntegrationTool[]; note?: string } {
  const native =
    tools.map((tool) => NATIVE_REPLACEMENTS[tool.slug]).find(Boolean) ??
    (provider === "slack" && query && SLACK_MARK_READ_QUERY.test(query)
      ? NATIVE_REPLACEMENTS.SLACK_SET_READ_CURSOR_IN_A_CONVERSATION
      : undefined);
  const empty =
    tools.length || !query?.trim()
      ? undefined
      : "No tool has every word of this query. The account may still have the tool: search again with one or two words, or without a query.";
  const note = [native, empty].filter(Boolean).join(" ");
  return note ? { tools, note } : { tools };
}

/** Runs one toolkit tool as the connected account; mailboxes and ad toolkits are refused. */
export async function runIntegrationTool(
  integration: ComposioIntegrationAccount,
  tool: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return executeIntegrationTool(
    integration,
    integrationToolSlug(integration, tool),
    args,
  );
}

/** Runs a tool only when Composio marks it read-only, so a read can never write. */
export async function readIntegrationTool(
  integration: ComposioIntegrationAccount,
  tool: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const slug = integrationToolSlug(integration, tool);
  if (
    integration.provider.id === "github" &&
    !isGithubReadTool(slug) &&
    !inEvalWorld(integration)
  ) {
    throw new GithubToolRefusedError(
      "Only listed GitHub read tools can run through read_integration_tool.",
    );
  }
  const readOnly = inEvalWorld(integration)
    ? evalWorldTool(() =>
        isEvalIntegrationToolReadOnly(integration.provider.id, slug),
      )
    : await withComposio("describe tool", async () =>
        (await requireComposio()).tools.getRawComposioToolBySlug(slug),
      ).then((described) => described.tags?.includes(READ_ONLY_TAG) ?? false);
  if (!readOnly)
    throw new SokoBotIntegrationError(
      `${slug} is not marked read-only; a tool that changes something runs through run_integration_tool`,
    );
  return executeIntegrationTool(integration, slug, args);
}

/** The tool's slug, after refusing mailboxes, ad toolkits and other toolkits' tools. */
function integrationToolSlug(
  integration: ComposioIntegrationAccount,
  tool: string,
): string {
  const refusal = adToolkitRefusal(integration.provider.id, tool);
  if (refusal) throw new SokoBotIntegrationError(refusal);
  if (isSokoBotEmailProvider(integration.provider.id)) {
    throw new SokoBotIntegrationError(
      "Mailboxes are read through search_inbox and read_email only",
    );
  }
  const slug = tool.trim().toUpperCase();
  const prefix = `${integration.provider.id.toUpperCase()}_`;
  if (!slug.startsWith(prefix)) {
    throw new SokoBotIntegrationError(
      `Tool ${tool} does not belong to ${integration.provider.name}`,
    );
  }
  return slug;
}

/** A Composio call the model is waiting on; well under the turn budget. */
export const COMPOSIO_TIMEOUT_MS = 45_000;

const COMPOSIO_CONNECTION_REASONS = [
  "auth_refresh_required",
  "connected_account_deleted",
  "connected_account_not_found",
] as const;
const SLACK_CONNECTION_REASONS = [
  "account_inactive",
  "invalid_auth",
  "token_expired",
  "token_revoked",
] as const;
type ConnectionReason =
  | (typeof COMPOSIO_CONNECTION_REASONS)[number]
  | (typeof SLACK_CONNECTION_REASONS)[number]
  | "invalid_grant";

/** Recognize explicit account errors in the failed tool envelope and keep only a fixed code. */
function connectionReason(
  provider: string,
  ...errors: unknown[]
): ConnectionReason | undefined {
  const known: readonly ConnectionReason[] = [
    ...COMPOSIO_CONNECTION_REASONS,
    ...(provider === "slack" ? SLACK_CONNECTION_REASONS : []),
    "invalid_grant",
  ];
  for (const error of errors) {
    const fields = record(error);
    for (const value of [error, fields?.code, fields?.error, fields?.message]) {
      if (typeof value !== "string") continue;
      const code = value.trim().toLowerCase().replace(/[ -]+/g, "_");
      const reason = known.find((candidate) => code === candidate);
      if (reason) return reason;
    }
  }
}

async function executeViaRest(
  integration: ComposioIntegrationAccount,
  slug: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const env = getEnv();
  const base = (
    env.COMPOSIO_API_BASE_URL ?? "https://backend.composio.dev"
  ).replace(/\/$/, "");
  const response = await fetch(
    `${base}/api/v3/tools/execute/${encodeURIComponent(slug)}`,
    {
      method: "POST",
      headers: {
        "x-api-key": env.COMPOSIO_API_KEY ?? "",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        user_id:
          integration.entityId ??
          (integration.sokoBotId
            ? composioEntityId(integration.sokoBotId)
            : missingEntity()),
        connected_account_id: integration.composioAccountId,
        arguments: args,
        version: "latest",
      }),
      // Every other external call in Core is bounded; this one was not, and it
      // is the only unbounded I/O a tool call can reach. A provider that never
      // answers held the whole turn open until the invocation was killed, which
      // leaves the turn RUNNING and the chat on "Thinking…".
      signal: AbortSignal.timeout(COMPOSIO_TIMEOUT_MS),
    },
  );
  const body = (await response.json().catch(() => ({}))) as {
    successful?: boolean;
    error?: string | { message?: string } | null;
    data?: Record<string, unknown>;
  };
  if (!response.ok || !body.successful) {
    const message =
      typeof body.error === "string" ? body.error : body.error?.message;
    const reason = connectionReason(
      integration.provider.id,
      body.error,
      body.data?.error,
    );
    throw new SokoBotIntegrationError(
      response.ok
        ? `${integration.provider.name}: ${message ?? "request failed"}`
        : `Composio (${slug}): ${message ?? `HTTP ${response.status}`}`,
      "UPSTREAM",
      { operation: slug, status: response.status, connectionReason: reason },
    );
  }
  return body.data ?? {};
}

/**
 * Lab seam: `SOKO_BOT_INTEGRATION_FIXTURES=record` writes every Composio
 * tool response to disk; `replay` answers from disk and refuses calls that
 * were never recorded. Keys drop time-window arguments so a recording made
 * today still matches tomorrow's request.
 */
export function integrationFixtureMode(): "record" | "replay" | null {
  const mode = process.env.SOKO_BOT_INTEGRATION_FIXTURES;
  return mode === "record" || mode === "replay" ? mode : null;
}

function fixtureDir(): string {
  return (
    process.env.SOKO_BOT_INTEGRATION_FIXTURE_DIR ??
    path.join(process.cwd(), "fixtures", "soko-bot-integrations")
  );
}

const TIME_ARGS = new Set([
  "timeMin",
  "timeMax",
  "start_datetime",
  "end_datetime",
  "filter",
]);

function fixtureKey(slug: string, args: Record<string, unknown>): string {
  const stable: Record<string, unknown> = {};
  for (const key of Object.keys(args).sort()) {
    if (TIME_ARGS.has(key)) continue;
    const value = args[key];
    stable[key] =
      key === "query" && typeof value === "string"
        ? value.replace(/after:\d+/g, "after:*").trim()
        : value;
  }
  const hash = createHash("sha1")
    .update(JSON.stringify(stable))
    .digest("hex")
    .slice(0, 10);
  return `${slug}.${hash}`;
}

/**
 * Whether this account belongs to the eval world. An eval account is never
 * sent to Composio, wherever the call comes from, and an eval lane's turn
 * may never use a real account: either would reach outside the benchmark.
 */
function inEvalWorld(integration: ComposioIntegrationAccount): boolean {
  if (isEvalIntegrationAccount(integration.composioAccountId)) return true;
  if (evalWorldWorkspace())
    throw new SokoBotIntegrationError(
      "An eval lane cannot use a real connected account",
      "IDENTITY_MISMATCH",
    );
  return false;
}

function evalWorldTool<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw new SokoBotIntegrationError(
      error instanceof Error ? error.message : "Not available",
      error instanceof EvalWorldRefusal ? "NOT_FOUND" : "UPSTREAM",
    );
  }
}

export async function executeIntegrationTool(
  integration: ComposioIntegrationAccount,
  slug: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const normalizedArgs = normalizeGitHubSearchArgs(slug, args);
  if (inEvalWorld(integration))
    return compactGitHubToolResult(
      slug,
      evalWorldTool(() =>
        runEvalIntegrationTool(integration.provider.id, slug, normalizedArgs),
      ),
    );
  if (integration.provider.id === "github") {
    const github = await githubToolPolicy(
      integration.composioAccountId,
      integration.sokoBotId,
    );
    if (!github.allows(slug))
      throw new GithubToolRefusedError(
        github.access !== "read_write"
          ? "GitHub is read-only. Use only the listed read tools. Ask the owner to reconnect for writes."
          : "This GitHub action is outside the allowed repository tools. Do not retry it.",
      );
  }
  const mode = integrationFixtureMode();
  const key = fixtureKey(slug, normalizedArgs);
  const file = path.join(fixtureDir(), `${key}.json`);
  if (mode === "replay") {
    try {
      const recorded = JSON.parse(await fs.readFile(file, "utf8")) as {
        data: Record<string, unknown>;
      };
      return compactGitHubToolResult(slug, recorded.data);
    } catch {
      // A listing may fall back to any recording of the same tool — the bot
      // phrases queries freely — but fetching one id must not, or replay
      // would hand back a different message than the one asked for.
      const strict = slug === integration.provider.tools.getMessage;
      const siblings = strict
        ? []
        : await fs.readdir(fixtureDir()).catch(() => []);
      const sibling = siblings.find((name) => name.startsWith(`${slug}.`));
      if (sibling) {
        const recorded = JSON.parse(
          await fs.readFile(path.join(fixtureDir(), sibling), "utf8"),
        ) as { data: Record<string, unknown> };
        return compactGitHubToolResult(slug, recorded.data);
      }
      throw new SokoBotIntegrationError(
        `No recording for ${slug} (${key}); run the lab with --record first`,
      );
    }
  }
  await requireComposio();
  // The SDK refuses `version: "latest"` for manual execution; the REST API
  // accepts it, so call it directly with the same key.
  const data = await withComposio(slug, () =>
    executeViaRest(integration, slug, normalizedArgs),
  );
  if (mode === "record") {
    await fs.mkdir(fixtureDir(), { recursive: true });
    await fs.writeFile(
      file,
      JSON.stringify(
        {
          slug,
          args: normalizedArgs,
          recordedAt: new Date().toISOString(),
          data,
        },
        null,
        2,
      ),
    );
  }
  return compactGitHubToolResult(slug, data);
}
