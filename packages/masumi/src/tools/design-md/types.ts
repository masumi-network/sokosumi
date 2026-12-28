import type { Result } from "neverthrow";

import type { DesignMdJobPayload, DesignMdSubmitInput } from "./schemas.js";

export interface DesignMdClientConfig {
  apiUrl?: string;
  apiKey: string;
  fetch?: typeof fetch;
}

export interface DesignMdRequestOptions {
  signal?: AbortSignal;
}

interface DesignMdHttpError {
  type: "http_error";
  status: number;
  message: string;
}

interface DesignMdJsonParseError {
  type: "json_parse_error";
  message: string;
}

interface DesignMdSchemaValidationError {
  type: "schema_validation_error";
  message: string;
}

interface DesignMdNetworkError {
  type: "network_error";
  message: string;
}

export type DesignMdClientError =
  | DesignMdHttpError
  | DesignMdJsonParseError
  | DesignMdSchemaValidationError
  | DesignMdNetworkError;

export interface DesignMdClient {
  submit(
    input: DesignMdSubmitInput,
    options?: DesignMdRequestOptions,
  ): Promise<Result<DesignMdJobPayload, DesignMdClientError>>;
  pollJob(
    jobId: string,
    options?: DesignMdRequestOptions,
  ): Promise<Result<DesignMdJobPayload, DesignMdClientError>>;
}
