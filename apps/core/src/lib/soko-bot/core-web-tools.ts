import prisma from "@/lib/db/prisma";
import { isEvalWorkspaceNow } from "@/lib/evals/eval-guard";
import { runInEvalWorld } from "@/lib/evals/eval-world-context";
import {
  recordSandboxAction,
  recordSandboxActionResult,
} from "@/services/soko-bot-sandbox-turn.service";
import { citableSources, fetchWebPage } from "@/soko-bot-runner/local-tools";
import { type ExaSearchResult, ExaUnavailableError, searchExa } from "./exa";
import { recordModelCall } from "./model-calls";
import { RuntimeEventLog, runtimeEvent } from "./turn-loop";

/** How long a recorded web call stays attributable to its turn. */
const CLAIMS_TTL_MS = 10 * 60_000;

const WEB_SEARCH_RESULTS = 5;

/**
 * One search straight against Exa. It used to be a whole call of the turn's
 * own model (Sol on a strong turn) that only forced the Gateway's search tool.
 */
async function searchTheWeb(input: {
  sessionId: string;
  turnId: string;
  toolInput: unknown;
}): Promise<{ query: string; results: ExaSearchResult["results"] }> {
  const { query } = input.toolInput as { query: string };
  let found: ExaSearchResult;
  try {
    found = await searchExa({ query, numResults: WEB_SEARCH_RESULTS });
  } catch (error) {
    throw new Error(
      error instanceof ExaUnavailableError
        ? "Web search is unavailable right now; use web_fetch on a page you know, or try again later."
        : "Web search failed; try other words, or use web_fetch on a page you know.",
    );
  }
  if (found.costUsd > 0) {
    // Billed like a model step, so credits and the spend breakdown include it.
    await new RuntimeEventLog(input.turnId, input.sessionId).append(
      runtimeEvent("step.completed", {
        modelId: "exa/search",
        usage: { costUsd: found.costUsd },
      }),
    );
    await recordModelCall({
      turnId: input.turnId,
      role: "search",
      label: "web_search",
      requestedModel: "exa/search",
      costUsd: found.costUsd,
    });
  }
  return { query, results: found.results };
}

/** The turn's workspace when it is an eval lane's, else null. */
async function evalTurnWorkspace(turnId: string): Promise<string | null> {
  const turn = await prisma.sokoBotTurn.findUnique({
    where: { id: turnId },
    select: { workspaceId: true },
  });
  return turn && (await isEvalWorkspaceNow(prisma, turn.workspaceId))
    ? turn.workspaceId
    : null;
}

/** An eval lane's page: from its fixed web, never the network. */
async function evalWebFetchPage(toolInput: unknown) {
  const { evalWebFetch } = await import("@/services/evals/eval-web-world");
  return evalWebFetch(toolInput as { url: string; maxChars?: number });
}

/**
 * The output with, on an owner's research request, a note to fill what the
 * web left open with a paid x402 lookup. Not for an eval lane, nor for a
 * sandbox script's call, which has no model to read it.
 */
async function withX402EnrichNote(
  input: { turnId: string; toolCallId: string },
  output: unknown,
): Promise<unknown> {
  if (
    input.toolCallId.startsWith("script:") ||
    typeof output !== "object" ||
    output === null ||
    Array.isArray(output)
  )
    return output;
  const { x402EnrichNote } = await import(
    "@/services/soko-bot-runtime/x402-lookup-first"
  );
  const note = await x402EnrichNote(input.turnId).catch(() => null);
  return note ? { ...output, x402: note } : output;
}

/**
 * Why a web read came back without what the bot asked for, or null: a fetch
 * with an error status or no text, a search with no results.
 */
export function webReadFailure(
  capability: "web_search" | "web_fetch",
  output: unknown,
): string | null {
  if (typeof output !== "object" || output === null) return null;
  if (capability === "web_search") {
    const results = (output as { results?: unknown }).results;
    return Array.isArray(results) && results.length === 0
      ? "The search found nothing."
      : null;
  }
  const { status, text } = output as { status?: unknown; text?: unknown };
  if (typeof status === "number" && status >= 400)
    return `The page did not load (status ${status}).`;
  return typeof text === "string" && !text.trim()
    ? "The page came back empty."
    : null;
}

/**
 * The output with, after a failed web read, a note to get the page or data
 * through x402; else the research note (`withX402EnrichNote`).
 */
async function withX402Note(
  input: {
    turnId: string;
    toolCallId: string;
    capability: "web_search" | "web_fetch";
  },
  output: unknown,
): Promise<unknown> {
  const failure = webReadFailure(input.capability, output);
  if (!failure || input.toolCallId.startsWith("script:"))
    return withX402EnrichNote(input, output);
  const note = await fallbackNote(input.turnId, failure);
  return note
    ? { ...(output as object), x402: note }
    : withX402EnrichNote(input, output);
}

/** The x402 fallback note, or null when the turn lookup fails. */
async function fallbackNote(
  turnId: string,
  failure: string,
): Promise<string | null> {
  const { x402FallbackNote } = await import(
    "@/services/soko-bot-runtime/x402-lookup-first"
  );
  return x402FallbackNote(turnId, failure).catch(() => null);
}

/** The error with the x402 note appended, when the turn could pay. */
async function withX402ErrorNote(
  input: { turnId: string; toolCallId: string },
  error: unknown,
): Promise<unknown> {
  // Only a read that failed on its own (network, timeout, search down): a
  // turn abort or a Core error keeps its type for the loop. A malformed or
  // non-http URL is the bot's own mistake: fixing the URL is free.
  const readFailed =
    error instanceof Error &&
    (error.constructor === Error ||
      error instanceof TypeError ||
      error.name === "TimeoutError") &&
    (error as { code?: unknown }).code !== "ERR_INVALID_URL" &&
    error.message !== "Only http and https URLs can be fetched";
  if (!readFailed || input.toolCallId.startsWith("script:")) return error;
  const note = await fallbackNote(input.turnId, error.message);
  return note ? new Error(note, { cause: error }) : error;
}

/**
 * Runs a read-only web tool in Core: every web search, and a fetch for a turn
 * without a sandbox. It writes the same audit row, web-taint mark and citable
 * sources through the sandbox service as the runner's own tools.
 */
export async function runCoreWebTool(input: {
  sessionId: string;
  turnId: string;
  capability: "web_search" | "web_fetch";
  toolCallId: string;
  toolInput: unknown;
}): Promise<unknown> {
  const claims = {
    sessionId: input.sessionId,
    turnId: input.turnId,
    expiresAt: Date.now() + CLAIMS_TTL_MS,
  };
  await recordSandboxAction(claims, {
    name: input.capability,
    toolCallId: input.toolCallId,
    toolInput: input.toolInput,
  });
  const report = (status: "completed" | "failed", output: unknown) => {
    const serialized = JSON.stringify(output ?? null);
    const truncated =
      serialized.length > 8_000 ||
      (typeof output === "object" &&
        output !== null &&
        (output as { truncated?: unknown }).truncated === true);
    return recordSandboxActionResult(claims, {
      name: input.capability,
      toolCallId: input.toolCallId,
      status,
      output: serialized.slice(0, 8_000),
      sources: citableSources(input.capability, output),
      ...(truncated ? { truncated: true } : {}),
    }).catch(() => undefined);
  };
  let evalWorkspace: string | null = null;
  // Set once the turn is known not to be an eval: only then a note is added.
  let live = false;
  try {
    evalWorkspace = await evalTurnWorkspace(input.turnId);
    live = !evalWorkspace;
    const run = (): Promise<unknown> =>
      input.capability === "web_fetch"
        ? evalWorkspace
          ? evalWebFetchPage(input.toolInput)
          : fetchWebPage(input.toolInput as { url: string })
        : searchTheWeb(input);
    const output = evalWorkspace
      ? await runInEvalWorld(evalWorkspace, run)
      : await run();
    await report("completed", output);
    return evalWorkspace ? output : await withX402Note(input, output);
  } catch (error) {
    await report("failed", {
      error: error instanceof Error ? error.message : "failed",
    });
    throw live ? await withX402ErrorNote(input, error) : error;
  }
}
