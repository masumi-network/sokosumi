import { InvalidPromptError } from "@ai-sdk/provider";

import { isRecord } from "./is-record.js";
import type { SokosumiProviderCallOptions } from "./types.js";

function pickString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function parseSokosumiProviderOptions(
  providerOptions: Record<string, unknown> | undefined,
): SokosumiProviderCallOptions {
  const raw = providerOptions?.sokosumi;
  if (!isRecord(raw)) {
    throw new InvalidPromptError({
      prompt: providerOptions,
      message:
        "providerOptions.sokosumi is required for @sokosumi/ai-provider (Coworker call options).",
    });
  }

  const coworkerBaseUrl = pickString(raw.coworkerBaseUrl) ?? null;
  const coworkerSlug = pickString(raw.coworkerSlug) ?? null;
  const sokosumiUserId = pickString(raw.sokosumiUserId) ?? null;
  const sokosumiOrganizationId = pickString(raw.sokosumiOrganizationId) ?? null;
  const previousResponseId = pickString(raw.previousResponseId) ?? null;
  const providerConversationId = pickString(raw.providerConversationId) ?? null;

  const getAuthorization =
    typeof raw.getAuthorization === "function"
      ? (raw.getAuthorization as () => string | Promise<string>)
      : undefined;
  const onResponseStarted =
    typeof raw.onResponseStarted === "function"
      ? (raw.onResponseStarted as (id: string) => void | Promise<void>)
      : undefined;
  const onResponseCompleted =
    typeof raw.onResponseCompleted === "function"
      ? (raw.onResponseCompleted as (id: string) => void | Promise<void>)
      : undefined;
  const onInvalidPreviousResponseId =
    typeof raw.onInvalidPreviousResponseId === "function"
      ? (raw.onInvalidPreviousResponseId as () => void | Promise<void>)
      : undefined;
  const onInvalidProviderConversationId =
    typeof raw.onInvalidProviderConversationId === "function"
      ? (raw.onInvalidProviderConversationId as () => void | Promise<void>)
      : undefined;

  if (!coworkerBaseUrl?.trim()) {
    throw new InvalidPromptError({
      prompt: raw,
      message: "providerOptions.sokosumi.coworkerBaseUrl is required.",
    });
  }
  if (!coworkerSlug?.trim()) {
    throw new InvalidPromptError({
      prompt: raw,
      message: "providerOptions.sokosumi.coworkerSlug is required.",
    });
  }
  if (!sokosumiUserId?.trim()) {
    throw new InvalidPromptError({
      prompt: raw,
      message: "providerOptions.sokosumi.sokosumiUserId is required.",
    });
  }
  if (!providerConversationId?.trim() && !previousResponseId?.trim()) {
    throw new InvalidPromptError({
      prompt: raw,
      message:
        "providerOptions.sokosumi.providerConversationId or providerOptions.sokosumi.previousResponseId is required.",
    });
  }
  if (!getAuthorization) {
    throw new InvalidPromptError({
      prompt: raw,
      message: "providerOptions.sokosumi.getAuthorization is required.",
    });
  }

  return {
    coworkerBaseUrl,
    coworkerSlug,
    sokosumiUserId,
    sokosumiOrganizationId,
    previousResponseId: previousResponseId?.trim().length
      ? previousResponseId.trim()
      : null,
    providerConversationId: providerConversationId?.trim().length
      ? providerConversationId.trim()
      : null,
    getAuthorization,
    onResponseStarted,
    onResponseCompleted,
    onInvalidPreviousResponseId,
    onInvalidProviderConversationId,
  };
}
