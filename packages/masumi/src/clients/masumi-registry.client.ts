import { err, ok, type Result } from "neverthrow";

import { extractNodeErrorMessageForLog } from "./node-error.js";
import { createClient } from "./openapi/generated/registry/client/index.js";
import {
  type GetRegistryEntrySpecResponse,
  getPaymentInformation,
  getRegistryEntrySpec,
  type PaymentInformation,
  type PostRegistryDiffResponse,
  type PostRegistryEntryData,
  type PostRegistryEntryResponse,
  postRegistryDiff,
  postRegistryEntry,
} from "./openapi/generated/registry/index.js";

interface RegistryClientRequestOptions {
  signal?: AbortSignal;
}

type RegistryEntryStatus = NonNullable<
  NonNullable<NonNullable<PostRegistryEntryData["body"]>["filter"]>["status"]
>[number];

export type RegistryEntry =
  PostRegistryEntryResponse["data"]["entries"][number];

export type RegistryEntrySpec = GetRegistryEntrySpecResponse["data"];

export interface ListRegistryEntriesParams {
  cursorId?: string;
  limit: number;
  /** Omit for the registry default, which returns only Online entries. */
  status?: RegistryEntryStatus[];
}

interface RegistryEntriesResult<TEntry> {
  data?: { data?: { entries: TEntry[] } };
  error?: unknown;
  response?: { status: number };
}

function readEntries<TEntry>(
  result: RegistryEntriesResult<TEntry>,
  apiKey: string,
): Result<TEntry[], string> {
  if (
    !result.data ||
    result.error ||
    !result.data.data ||
    result.response?.status !== 200
  ) {
    // Not `String(result.error)`: that is the registry's response body
    // verbatim, and callers log this string. A proxy answering for the
    // registry decides its length and its content, so the whole page would
    // reach stdout unbounded.
    //
    // The ForLog variant, because no caller echoes this value. The plain
    // one returns an envelope-shaped message whole, which leaves the far
    // side free to pick the length after all.
    return err(
      result.error
        ? extractNodeErrorMessageForLog(result.error, apiKey)
        : "Unknown error",
    );
  }
  return ok(result.data.data.entries);
}

export function createRegistryClient(
  network: "Preprod" | "Mainnet",
  apiUrl: string,
  apiKey: string,
) {
  const client = () => {
    const registryClient = createClient({
      baseUrl: apiUrl,
    });
    registryClient.setConfig({
      headers: { token: apiKey },
    });
    return registryClient;
  };

  return {
    async getAgentsDiff(
      statusUpdatedAfter: Date,
      cursorId: string | null,
      limit: number = 20,
      options: RegistryClientRequestOptions = {},
    ): Promise<Result<PostRegistryDiffResponse["data"]["entries"], string>> {
      const response = await postRegistryDiff({
        client: client(),
        body: {
          network,
          statusUpdatedAfter,
          cursorId: cursorId ?? undefined,
          limit,
        },
        signal: options.signal,
      });
      return readEntries(response, apiKey);
    },

    /**
     * One page of registry entries for this client's network, newest id
     * first. The registry's cursor is inclusive: a page fetched with
     * `cursorId` starts with that entry again.
     */
    async listEntries(
      params: ListRegistryEntriesParams,
      options: RegistryClientRequestOptions = {},
    ): Promise<Result<RegistryEntry[], string>> {
      const response = await postRegistryEntry({
        client: client(),
        body: {
          network,
          limit: params.limit,
          cursorId: params.cursorId,
          filter: params.status ? { status: params.status } : undefined,
        },
        signal: options.signal,
      });
      return readEntries(response, apiKey);
    },

    async getPaymentInformation(
      agentIdentifier: string,
      options: RegistryClientRequestOptions = {},
    ): Promise<Result<PaymentInformation, string>> {
      const response = await getPaymentInformation({
        client: client(),
        query: { agentIdentifier },
        signal: options.signal,
      });
      if (
        !response.data ||
        response.error ||
        !response.data.data ||
        response.response?.status !== 200
      ) {
        return err(
          response.error
            ? extractNodeErrorMessageForLog(response.error, apiKey)
            : "Unknown error",
        );
      }
      return ok(response.data.data);
    },

    /**
     * The registry's cached, validated spec of one OpenApi, X402 or A2A
     * entry. `null` when the registry has no such entry or the entry is a
     * Standard one (both 404).
     */
    async getEntrySpec(
      agentIdentifier: string,
      options: RegistryClientRequestOptions = {},
    ): Promise<Result<RegistryEntrySpec | null, string>> {
      const result = await getRegistryEntrySpec({
        client: client(),
        query: { network, agentIdentifier },
        signal: options.signal,
      });
      if (result.response?.status === 404) return ok(null);
      if (
        !result.data?.data ||
        result.error ||
        result.response?.status !== 200
      ) {
        return err(
          result.error
            ? extractNodeErrorMessageForLog(result.error, apiKey)
            : "Unknown error",
        );
      }
      return ok(result.data.data);
    },
  };
}
