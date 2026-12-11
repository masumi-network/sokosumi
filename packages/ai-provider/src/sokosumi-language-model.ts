import {
  APICallError,
  EmptyResponseBodyError,
  type LanguageModelV4,
  type LanguageModelV4CallOptions,
  type LanguageModelV4Content,
  type LanguageModelV4GenerateResult,
  type LanguageModelV4StreamResult,
  type SharedV4Warning,
} from "@ai-sdk/provider";
import { ssrfSafeStreamFetch } from "@sokosumi/net";
import { parseSokosumiProviderOptions } from "./parse-provider-options.js";
import {
  buildResponsesApiWarnings,
  lastTurnToResponsesInput,
  promptToResponsesInput,
} from "./prompt/to-responses-input.js";
import { withConversationCommitPolicy } from "./stream/conversation-commit-policy.js";
import {
  createResponsesSseToV4Stream,
  emptyUsage,
  finishStop,
} from "./stream/responses-sse-to-v4-stream.js";

const MAX_COWORKER_STREAM_RESPONSE_BYTES = 16 * 1024 * 1024;

const DEFAULT_MODEL_ID = "openai/gpt-5.4";
const SOKOSUMI_SUPPORTED_URL_PATTERNS: Record<string, RegExp[]> = {
  // The Responses API mapping forwards these as image_url/file_url or inline data.
  "*": [/^https?:\/\//i, /^data:/i],
};

export type SokosumiLanguageModel = LanguageModelV4 & {
  readonly provider: "sokosumi";
};

export function createSokosumiLanguageModel(
  modelId: string | null,
): SokosumiLanguageModel {
  const modelIdForLanguageModel =
    typeof modelId === "string" && modelId.trim().length > 0
      ? modelId
      : DEFAULT_MODEL_ID;
  async function doGenerate(
    options: LanguageModelV4CallOptions,
  ): Promise<LanguageModelV4GenerateResult> {
    const streamResult = await doStream(options);
    const reader = streamResult.stream.getReader();
    const content: LanguageModelV4Content[] = [];
    let textBuffer = "";
    let reasoningBuffer = "";
    let warnings: SharedV4Warning[] = [];
    let finishReason = finishStop();
    let usage = emptyUsage();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        switch (value.type) {
          case "stream-start":
            warnings = value.warnings;
            break;
          case "text-delta":
            textBuffer += value.delta;
            break;
          case "reasoning-start":
            reasoningBuffer = "";
            break;
          case "reasoning-delta":
            reasoningBuffer += value.delta;
            break;
          case "reasoning-end":
            if (reasoningBuffer.trim().length > 0) {
              content.push({
                type: "reasoning",
                text: reasoningBuffer,
              });
            }
            reasoningBuffer = "";
            break;
          case "finish":
            finishReason = value.finishReason;
            usage = value.usage;
            break;
          default:
            break;
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (textBuffer.trim().length > 0) {
      content.push({ type: "text", text: textBuffer });
    }

    return {
      content,
      finishReason,
      usage,
      warnings,
      request: streamResult.request,
      response: streamResult.response,
    };
  }

  async function doStream(
    options: LanguageModelV4CallOptions,
  ): Promise<LanguageModelV4StreamResult> {
    const sokosumiOpts = parseSokosumiProviderOptions(
      options.providerOptions as Record<string, unknown> | undefined,
    );
    const promptWarnings = buildResponsesApiWarnings(options.prompt);

    return streamCoworkerWithRetry(promptWarnings, sokosumiOpts, options);
  }

  return {
    specificationVersion: "v4",
    provider: "sokosumi",
    modelId: modelIdForLanguageModel,
    supportedUrls: SOKOSUMI_SUPPORTED_URL_PATTERNS,
    doGenerate,
    doStream,
  };
}

async function streamCoworkerWithRetry(
  promptWarnings: SharedV4Warning[],
  sokosumiOpts: ReturnType<typeof parseSokosumiProviderOptions>,
  options: LanguageModelV4CallOptions,
): Promise<LanguageModelV4StreamResult> {
  const inConversationMode = Boolean(
    sokosumiOpts.providerConversationId?.trim(),
  );
  const openStream = () =>
    streamCoworker(promptWarnings, sokosumiOpts, options);

  if (!inConversationMode) {
    return openStream();
  }

  return withConversationCommitPolicy(openStream);
}

async function streamCoworker(
  promptWarnings: SharedV4Warning[],
  sokosumiOpts: ReturnType<typeof parseSokosumiProviderOptions>,
  options: LanguageModelV4CallOptions,
): Promise<LanguageModelV4StreamResult> {
  const providerConvId = sokosumiOpts.providerConversationId?.trim() ?? null;
  const previousResponseId = sokosumiOpts.previousResponseId?.trim() ?? null;

  const fullResponsesInput = promptToResponsesInput(options.prompt);
  const responsesInput = lastTurnToResponsesInput(options.prompt);

  if (responsesInput.length === 0) {
    throw new APICallError({
      message:
        "Sokosumi provider: prompt produced an empty Responses API input (no supported content to send).",
      url: `${(sokosumiOpts.coworkerBaseUrl ?? "").replace(/\/$/, "")}/responses`,
      requestBodyValues: { responsesInput },
      isRetryable: false,
    });
  }

  const base = (sokosumiOpts.coworkerBaseUrl ?? "").replace(/\/$/, "");
  const url = `${base}/responses`;

  type CoworkerResponsesBody = {
    input: typeof fullResponsesInput;
    stream: boolean;
    conversation?: string;
    previous_response_id?: string;
  };

  function buildCoworkerResponsesBody(
    input: typeof fullResponsesInput,
  ): CoworkerResponsesBody {
    const body: CoworkerResponsesBody = {
      input,
      stream: true,
    };
    if (providerConvId) {
      body.conversation = providerConvId;
      return body;
    }
    if (previousResponseId) {
      body.previous_response_id = previousResponseId;
    }
    return body;
  }

  function throwCoworkerResponsesApiError(
    res: Response,
    errorText: string,
    bodyForError: CoworkerResponsesBody,
  ): never {
    throw new APICallError({
      message: `Coworker Responses API error: ${res.status} ${errorText}`,
      url,
      requestBodyValues: bodyForError,
      statusCode: res.status,
      responseBody: errorText,
      isRetryable: res.status >= 500,
    });
  }

  let body = buildCoworkerResponsesBody(responsesInput);

  let requestBodyForError: CoworkerResponsesBody = body;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Sokosumi-User-Id": sokosumiOpts.sokosumiUserId ?? "",
    "X-Coworker-Slug": sokosumiOpts.coworkerSlug ?? "",
  };
  if (sokosumiOpts.sokosumiOrganizationId?.trim()) {
    headers["X-Sokosumi-Organization-Id"] =
      sokosumiOpts.sokosumiOrganizationId.trim();
  }
  if (options.headers) {
    for (const [k, v] of Object.entries(options.headers)) {
      const lower = k.toLowerCase();
      if (
        v !== undefined &&
        lower !== "accept-encoding" &&
        lower !== "authorization"
      ) {
        headers[k] = v;
      }
    }
  }

  headers["Accept-Encoding"] = "identity";

  async function sendCoworkerResponsesRequest(
    requestBody: CoworkerResponsesBody,
  ): Promise<Response> {
    // Sign per attempt so retries never reuse a jti.
    const authorization = (await sokosumiOpts.getAuthorization?.())?.trim();
    if (!authorization) {
      throw new Error(
        "Sokosumi provider: getAuthorization returned an empty Authorization header.",
      );
    }

    return ssrfSafeStreamFetch(url, {
      method: "POST",
      redirect: "manual",
      maxResponseBytes: MAX_COWORKER_STREAM_RESPONSE_BYTES,
      headers: {
        ...headers,
        Authorization: authorization,
      },
      body: JSON.stringify(requestBody),
      signal: options.abortSignal,
    });
  }

  async function fetchCoworkerResponses(
    requestBody: CoworkerResponsesBody,
  ): Promise<Response> {
    let response = await sendCoworkerResponsesRequest(requestBody);

    if (!response.ok) {
      const errorText = await response.text().catch(() => "Unknown error");
      const isInvalidConversationId =
        response.status >= 400 &&
        Boolean(requestBody.conversation) &&
        (errorText.includes("invalid_conversation") ||
          errorText.includes("conversation not found") ||
          errorText.includes("invalid_conversation_id") ||
          errorText.includes("Unknown conversation"));

      if (isInvalidConversationId) {
        const notify = sokosumiOpts.onInvalidProviderConversationId;
        if (notify) {
          try {
            await Promise.resolve(notify());
          } catch (_error) {}
        }
        const retryBody: CoworkerResponsesBody = {
          input: fullResponsesInput,
          stream: true,
        };
        body = retryBody;
        requestBodyForError = retryBody;
        response = await sendCoworkerResponsesRequest(retryBody);
      } else {
        throwCoworkerResponsesApiError(
          response,
          errorText,
          requestBodyForError,
        );
      }
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => "Unknown error");
      throwCoworkerResponsesApiError(response, errorText, requestBodyForError);
    }

    return response;
  }

  const response = await fetchCoworkerResponses(body);

  if (!response.body) {
    throw new EmptyResponseBodyError({
      message: "Coworker Responses API returned no body",
    });
  }

  return {
    stream: createResponsesSseToV4Stream(response.body, {
      warnings: promptWarnings,
      onResponseStarted: sokosumiOpts.onResponseStarted,
      onResponseCompleted: sokosumiOpts.onResponseCompleted,
    }),
    request: { body },
    response: {
      headers: headersToRecord(response.headers),
    },
  };
}

function headersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}
