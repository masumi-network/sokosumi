import {
  CALL_TOOL_DESCRIPTION,
  CALL_TOOL_NAME,
  FIND_TOOL_DESCRIPTION,
  FIND_TOOL_MAX_MATCHES,
  FIND_TOOL_NAME,
  SOKO_BOT_TOOL_DESCRIPTIONS,
  type SokoBotCapability,
  sokoBotCallToolInputSchema,
  sokoBotFindToolInputSchema,
  sokoBotToolInputSchema,
} from "@sokosumi/soko-bot";
import { type ToolSet, tool } from "ai";
import { z } from "zod";
import { classifyCoreToolError, TypedToolError } from "./tool-errors";
import { partTools, type TurnPart } from "./turn-parts";

/**
 * Per-turn split between directly-loaded core tools and long-tail deferred
 * tools behind `find_tool` and `call_tool`. Permissions stay anchored to
 * `granted` (the turn's route grant) and are enforced again by Core.
 */
export interface PreparedDeferredTools {
  /** Capabilities exposed directly in the AI SDK tool set. */
  core: readonly SokoBotCapability[];
  /** Capabilities deferred behind `find_tool` and `call_tool`. */
  deferred: readonly SokoBotCapability[];
  /** Subset of offered capabilities actually granted on this turn's route. */
  granted: readonly SokoBotCapability[];
}

/** Extracts the underlying capability name when `call_tool` wraps a call. */
export function invokedToolName(toolName: string, input: unknown): string {
  if (toolName !== CALL_TOOL_NAME) return toolName;
  if (
    typeof input === "object" &&
    input !== null &&
    "name" in input &&
    typeof input.name === "string" &&
    input.name.trim().length > 0
  ) {
    return input.name.trim();
  }
  return toolName;
}

/** Unwraps `call_tool({ name, input })` for read/idle round classification. */
export function unwrapDeferredToolCall(call: {
  toolName: string;
  input: unknown;
}): { toolName: string; input: unknown } {
  if (call.toolName !== CALL_TOOL_NAME) return call;
  if (
    typeof call.input === "object" &&
    call.input !== null &&
    "name" in call.input &&
    typeof call.input.name === "string" &&
    call.input.name.trim().length > 0
  ) {
    return {
      toolName: call.input.name.trim(),
      input: "input" in call.input ? call.input.input : undefined,
    };
  }
  return call;
}

export interface FoundDeferredTool {
  name: SokoBotCapability;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface FindDeferredToolsResult {
  matches: FoundDeferredTool[];
  alreadyDirect?: string[];
  unavailableOnThisTurn?: string[];
  unknown?: string[];
  suggestions?: string[];
  note?: string;
}

function tokenize(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 2),
    ),
  ];
}

function scoreCandidate(
  capability: SokoBotCapability,
  description: string,
  normalizedQuery: string,
  underscoreQuery: string,
  tokens: readonly string[],
): number {
  const lowerName = capability.toLowerCase();
  if (lowerName === normalizedQuery || lowerName === underscoreQuery) {
    return 100;
  }
  let score = 0;
  if (
    underscoreQuery.length >= 2 &&
    (lowerName.includes(underscoreQuery) || lowerName.includes(normalizedQuery))
  ) {
    score += 50;
  }
  const nameSegments = lowerName.split("_");
  const lowerDesc = description.toLowerCase();
  for (const token of tokens) {
    if (nameSegments.includes(token)) score += 20;
    else if (nameSegments.some((segment) => segment.startsWith(token)))
      score += 12;
    else if (lowerName.includes(token)) score += 8;
    if (lowerDesc.includes(token)) score += 4;
  }
  return score;
}

function jsonSchemaFor(
  capability: SokoBotCapability,
  options: {
    planLoop?: boolean;
    gtmChannelWeighting?: boolean;
    weeklyMetricsAdaptation?: boolean;
    trendRadar?: boolean;
    launchVideoStorytelling?: boolean;
    marketingCouncil?: boolean;
  },
): Record<string, unknown> {
  return z.toJSONSchema(sokoBotToolInputSchema(capability, options), {
    unrepresentable: "any",
  }) as Record<string, unknown>;
}

function descriptionFor(
  capability: SokoBotCapability,
  descriptions?: Partial<Record<SokoBotCapability, string>>,
): string {
  return descriptions?.[capability] ?? SOKO_BOT_TOOL_DESCRIPTIONS[capability];
}

/**
 * Searches and loads full JSON schemas ONLY for deferred tools actually granted
 * on this turn's route (`deferred ∩ granted`). Tools outside the route grant
 * never return schemas.
 */
export function findDeferredTools(options: {
  query?: string;
  names?: readonly string[];
  core: ReadonlySet<SokoBotCapability>;
  deferred: readonly SokoBotCapability[];
  granted: ReadonlySet<SokoBotCapability>;
  descriptions?: Partial<Record<SokoBotCapability, string>>;
  planLoop?: boolean;
  gtmChannelWeighting?: boolean;
  weeklyMetricsAdaptation?: boolean;
  trendRadar?: boolean;
  launchVideoStorytelling?: boolean;
  marketingCouncil?: boolean;
}): FindDeferredToolsResult {
  const {
    query,
    names,
    core,
    deferred,
    granted,
    descriptions,
    planLoop,
    gtmChannelWeighting,
    weeklyMetricsAdaptation,
    trendRadar,
    launchVideoStorytelling,
    marketingCouncil,
  } = options;
  const schemaOptions = {
    planLoop,
    gtmChannelWeighting,
    weeklyMetricsAdaptation,
    trendRadar,
    launchVideoStorytelling,
    marketingCouncil,
  };
  const trimmedQuery = query?.trim() ?? "";
  const requestedNames = (names ?? [])
    .map((name) => name.trim())
    .filter(Boolean);
  if (!trimmedQuery && requestedNames.length === 0) {
    return {
      matches: [],
      note: "Pass `names` (up to 5 exact deferred tool names from the index) or `query` keywords.",
    };
  }

  const deferredSet = new Set<string>(deferred);
  const grantedDeferred = deferred.filter((cap) => granted.has(cap));
  const grantedDeferredSet = new Set<string>(grantedDeferred);
  const matched = new Map<SokoBotCapability, FoundDeferredTool>();
  const alreadyDirect: string[] = [];
  const unavailableOnThisTurn: string[] = [];
  const unknown: string[] = [];

  for (const name of requestedNames) {
    if (matched.size >= FIND_TOOL_MAX_MATCHES) break;
    if (grantedDeferredSet.has(name)) {
      const cap = name as SokoBotCapability;
      matched.set(cap, {
        name: cap,
        description: descriptionFor(cap, descriptions),
        inputSchema: jsonSchemaFor(cap, schemaOptions),
      });
    } else if (core.has(name as SokoBotCapability)) {
      alreadyDirect.push(name);
    } else if (deferredSet.has(name)) {
      unavailableOnThisTurn.push(name);
    } else {
      unknown.push(name);
    }
  }

  if (trimmedQuery && matched.size < FIND_TOOL_MAX_MATCHES) {
    const normalized = trimmedQuery.toLowerCase();
    const underscore = normalized.replace(/[^a-z0-9]+/g, "_");
    const tokens = tokenize(trimmedQuery);
    const ranked = grantedDeferred
      .filter((cap) => !matched.has(cap))
      .map((cap) => ({
        cap,
        score: scoreCandidate(
          cap,
          descriptionFor(cap, descriptions),
          normalized,
          underscore,
          tokens,
        ),
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.cap.localeCompare(b.cap));

    for (const entry of ranked) {
      if (matched.size >= FIND_TOOL_MAX_MATCHES) break;
      matched.set(entry.cap, {
        name: entry.cap,
        description: descriptionFor(entry.cap, descriptions),
        inputSchema: jsonSchemaFor(entry.cap, schemaOptions),
      });
    }

    if (matched.size === 0 && tokens.length > 0) {
      for (const cap of core) {
        if (
          scoreCandidate(
            cap,
            descriptionFor(cap, descriptions),
            normalized,
            underscore,
            tokens,
          ) >= 20
        ) {
          alreadyDirect.push(cap);
        }
      }
      for (const cap of deferred) {
        if (grantedDeferredSet.has(cap)) continue;
        if (
          scoreCandidate(
            cap,
            descriptionFor(cap, descriptions),
            normalized,
            underscore,
            tokens,
          ) >= 20
        ) {
          unavailableOnThisTurn.push(cap);
        }
      }
    }
  }

  const suggestions =
    unknown.length > 0
      ? grantedDeferred
          .map((cap) => ({
            cap,
            score: Math.max(
              ...unknown.map((bad) =>
                scoreCandidate(
                  cap,
                  descriptionFor(cap, descriptions),
                  bad.toLowerCase(),
                  bad.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
                  tokenize(bad),
                ),
              ),
            ),
          }))
          .filter((entry) => entry.score > 0)
          .sort((a, b) => b.score - a.score || a.cap.localeCompare(b.cap))
          .slice(0, 5)
          .map((entry) => entry.cap)
      : [];

  const notes: string[] = [];
  if (alreadyDirect.length > 0) {
    notes.push(
      `Already loaded as direct tool(s): ${[...new Set(alreadyDirect)].join(", ")}. Call directly.`,
    );
  }
  if (unavailableOnThisTurn.length > 0) {
    notes.push(
      `Not permitted on this turn's route: ${[...new Set(unavailableOnThisTurn)].join(", ")}.`,
    );
  }
  if (unknown.length > 0) {
    notes.push(`Not available on this turn: ${unknown.join(", ")}.`);
  }

  return {
    matches: [...matched.values()],
    ...(alreadyDirect.length > 0
      ? { alreadyDirect: [...new Set(alreadyDirect)] }
      : {}),
    ...(unavailableOnThisTurn.length > 0
      ? { unavailableOnThisTurn: [...new Set(unavailableOnThisTurn)] }
      : {}),
    ...(unknown.length > 0 ? { unknown } : {}),
    ...(suggestions.length > 0 ? { suggestions } : {}),
    ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
  };
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 6)
    .map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${path}${issue.message}`;
    })
    .join("; ");
}

export interface BuildTurnToolSetOptions {
  capabilities: readonly SokoBotCapability[];
  deferredTools?: PreparedDeferredTools | null;
  descriptions?: Partial<Record<SokoBotCapability, string>>;
  planLoop?: boolean;
  /** Opt-in CMO GTM channel-weighting flag (extends `read_writing_skill` enum). */
  gtmChannelWeighting?: boolean;
  /** Opt-in CMO weekly metrics adaptation flag (extends `read_writing_skill` enum). */
  weeklyMetricsAdaptation?: boolean;
  /** Opt-in CMO Trend Radar flag (extends `read_writing_skill` enum). */
  trendRadar?: boolean;
  /** Opt-in CMO launch video storytelling flag (extends `read_writing_skill` enum). */
  launchVideoStorytelling?: boolean;
  /** Opt-in CMO Marketing Council flag (extends skill reader schemas with `advisors`). */
  marketingCouncil?: boolean;
  /** Wrap pre-dispatch call_tool validation/availability rejections in TypedToolError. */
  typedToolErrors?: boolean;
  executeCapability: (
    capability: SokoBotCapability,
    input: unknown,
    callOptions: { toolCallId: string; abortSignal?: AbortSignal },
  ) => Promise<unknown>;
}

/**
 * Builds the turn's AI SDK `ToolSet` and a scoped builder for `TurnPart`s.
 * When `deferredTools` is active, exposes `[...core, find_tool, call_tool]`
 * with `call_tool` validating schemas and dispatching through the exact same
 * `executeCapability` path and grant checks as direct calls.
 */
export function buildTurnToolSet(options: BuildTurnToolSetOptions): {
  tools: ToolSet;
  partToolsFor: (part: Pick<TurnPart, "tools">) => ToolSet;
} {
  const {
    capabilities,
    deferredTools,
    descriptions,
    planLoop,
    gtmChannelWeighting,
    weeklyMetricsAdaptation,
    trendRadar,
    launchVideoStorytelling,
    marketingCouncil,
    typedToolErrors,
    executeCapability,
  } = options;
  const schemaOptions = {
    planLoop,
    gtmChannelWeighting,
    weeklyMetricsAdaptation,
    trendRadar,
    launchVideoStorytelling,
    marketingCouncil,
  };
  const makeDirectTool = (capability: SokoBotCapability) =>
    tool({
      description: descriptionFor(capability, descriptions),
      inputSchema: sokoBotToolInputSchema(capability, schemaOptions),
      execute: (
        input: unknown,
        callOptions: { toolCallId: string; abortSignal?: AbortSignal },
      ) => executeCapability(capability, input, callOptions),
    });

  if (!deferredTools || deferredTools.deferred.length === 0) {
    const tools: ToolSet = {};
    for (const capability of capabilities) {
      tools[capability] = makeDirectTool(capability);
    }
    return {
      tools,
      partToolsFor: (part) => partTools(tools, part),
    };
  }

  // Defensively intersect against `capabilities` so deferred metadata can
  // never widen what this turn or runtime is permitted to offer.
  const offeredSet = new Set<SokoBotCapability>(capabilities);
  const core = deferredTools.core.filter((cap) => offeredSet.has(cap));
  const deferred = deferredTools.deferred.filter((cap) => offeredSet.has(cap));
  if (deferred.length === 0) {
    const tools: ToolSet = {};
    for (const capability of capabilities) {
      tools[capability] = makeDirectTool(capability);
    }
    return {
      tools,
      partToolsFor: (part) => partTools(tools, part),
    };
  }

  const coreSet = new Set<SokoBotCapability>(core);
  const grantedSet = new Set<SokoBotCapability>(
    deferredTools.granted.filter((cap) => offeredSet.has(cap)),
  );

  const tools: ToolSet = {};
  for (const capability of core) {
    tools[capability] = makeDirectTool(capability);
  }

  tools[FIND_TOOL_NAME] = tool({
    description: FIND_TOOL_DESCRIPTION,
    inputSchema: sokoBotFindToolInputSchema,
    async execute(input) {
      return findDeferredTools({
        query: input.query,
        names: input.names,
        core: coreSet,
        deferred,
        granted: grantedSet,
        descriptions,
        planLoop,
        gtmChannelWeighting,
        weeklyMetricsAdaptation,
        trendRadar,
        launchVideoStorytelling,
        marketingCouncil,
      });
    },
  });

  const rejectCallTool = (status: 400 | 403, message: string): never => {
    if (typedToolErrors) {
      throw new TypedToolError(classifyCoreToolError({ status, message }));
    }
    throw new Error(message);
  };

  tools[CALL_TOOL_NAME] = tool({
    description: CALL_TOOL_DESCRIPTION,
    inputSchema: sokoBotCallToolInputSchema,
    async execute(
      input,
      callOptions: { toolCallId: string; abortSignal?: AbortSignal },
    ) {
      const targetName = input.name.trim();
      if (targetName === FIND_TOOL_NAME || targetName === CALL_TOOL_NAME) {
        rejectCallTool(
          400,
          `Cannot invoke "${targetName}" through ${CALL_TOOL_NAME}; call it directly.`,
        );
      }
      if (!offeredSet.has(targetName as SokoBotCapability)) {
        rejectCallTool(
          403,
          `Tool "${targetName}" is not available on this turn.`,
        );
      }
      const capability = targetName as SokoBotCapability;
      if (!grantedSet.has(capability)) {
        rejectCallTool(
          403,
          `Tool "${capability}" is not available on this turn's route.`,
        );
      }
      const parsed = sokoBotToolInputSchema(
        capability,
        schemaOptions,
      ).safeParse(input.input ?? {});
      if (!parsed.success) {
        rejectCallTool(
          400,
          `Invalid input for ${capability}: ${formatZodIssues(parsed.error)}. Call ${FIND_TOOL_NAME}({ names: ["${capability}"] }) to inspect its exact input schema.`,
        );
      }
      return executeCapability(capability, parsed.data, callOptions);
    },
  });

  // Turn parts (e.g. Cuso onboarding briefs) receive ONLY their small explicit
  // `part.tools` subset directly — never `find_tool` or `call_tool` — so a
  // part cannot escape its narrow tool list and still accesses deferred tools
  // listed in `part.tools` (such as `save_brand_brain`).
  const partToolsFor = (part: Pick<TurnPart, "tools">): ToolSet => {
    const subset: ToolSet = {};
    for (const capability of capabilities) {
      if (part.tools.includes(capability)) {
        subset[capability] = makeDirectTool(capability);
      }
    }
    return subset;
  };

  return { tools, partToolsFor };
}
