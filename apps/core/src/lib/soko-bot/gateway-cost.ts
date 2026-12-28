/**
 * AI Gateway reports per-call cost in provider metadata; absent means unpriced.
 *
 * Shared because three separate model calls make up one turn — the agent loop,
 * the classifier that routes it, and the judge that scores it — and a bot's
 * reported spend is only honest if all three read the cost the same way.
 */
export function gatewayCostUsd(metadata: unknown): number {
  if (!metadata || typeof metadata !== "object") return 0;
  const gateway = (metadata as Record<string, unknown>).gateway;
  if (!gateway || typeof gateway !== "object") return 0;
  const cost = (gateway as Record<string, unknown>).cost;
  const parsed = typeof cost === "string" ? Number(cost) : cost;
  return typeof parsed === "number" && Number.isFinite(parsed) && parsed > 0
    ? parsed
    : 0;
}

function tokenCount(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value && typeof value === "object" && "total" in value)
    return tokenCount((value as { total: unknown }).total);
  return 0;
}

function nestedTokenValue(
  value: unknown,
  key: "cacheRead" | "cacheWrite" | "reasoning",
): unknown {
  return value && typeof value === "object" && key in value
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/**
 * Usage of one language-model call as the Gateway reports it on the wire:
 * token counts are plain numbers or `{ total, … }` objects depending on the
 * spec version.
 */
export function gatewayCallUsage(result: {
  usage?: {
    inputTokens?: unknown;
    outputTokens?: unknown;
    inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number };
    outputTokenDetails?: { reasoningTokens?: number };
  };
  providerMetadata?: unknown;
}) {
  const input = result.usage?.inputTokens;
  const details = result.usage?.inputTokenDetails;
  const reasoningTokens = tokenCount(
    result.usage?.outputTokenDetails?.reasoningTokens ??
      nestedTokenValue(result.usage?.outputTokens, "reasoning"),
  );
  return {
    inputTokens: tokenCount(input),
    outputTokens: tokenCount(result.usage?.outputTokens),
    ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
    cacheReadTokens: tokenCount(
      details?.cacheReadTokens ?? nestedTokenValue(input, "cacheRead"),
    ),
    cacheWriteTokens: tokenCount(
      details?.cacheWriteTokens ?? nestedTokenValue(input, "cacheWrite"),
    ),
    costUsd: gatewayCostUsd(result.providerMetadata),
  };
}

/** Whether a call's content includes a Gateway-run tool of this name. */
export function gatewayRanTool(content: unknown, toolName: string): boolean {
  return (
    Array.isArray(content) &&
    content.some((part) => {
      if (part === null || typeof part !== "object") return false;
      const record = part as {
        type?: unknown;
        toolName?: unknown;
        providerExecuted?: unknown;
      };
      return (
        record.toolName === toolName &&
        (record.type === "tool-result" || record.providerExecuted === true)
      );
    })
  );
}

/** Count of agent-executed tool calls emitted in one Gateway step stream. */
export function gatewayAgentToolCallCount(content: unknown): number {
  if (!Array.isArray(content)) return 0;
  const providerResultIds = new Set<string>();
  for (const part of content) {
    if (
      part !== null &&
      typeof part === "object" &&
      (part as { type?: unknown }).type === "tool-result" &&
      typeof (part as { toolCallId?: unknown }).toolCallId === "string"
    ) {
      providerResultIds.add((part as { toolCallId: string }).toolCallId);
    }
  }
  let count = 0;
  for (const part of content) {
    if (part === null || typeof part !== "object") continue;
    const record = part as {
      type?: unknown;
      toolCallId?: unknown;
      providerExecuted?: unknown;
    };
    if (
      record.type === "tool-call" &&
      record.providerExecuted !== true &&
      !(
        typeof record.toolCallId === "string" &&
        providerResultIds.has(record.toolCallId)
      )
    ) {
      count += 1;
    }
  }
  return count;
}
