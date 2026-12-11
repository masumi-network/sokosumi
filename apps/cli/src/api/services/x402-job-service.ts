import type { CoreHttpClient } from "../http-client.js";
import { type AgentJob, parseAgentJob } from "../models/agent-job.js";
import { parseApiResponse } from "../models/api-response.js";
import {
  asRecord,
  nullableNumber,
  nullableString,
  requireId,
} from "../models/parse-helpers.js";

/** Body of `POST /v1/agents/{id}/x402-jobs` and `POST /v1/tasks/{id}/x402-jobs`. */
export interface X402JobRequest {
  resource: string;
  method?: "GET" | "POST";
  body?: unknown;
  maxCredits: number;
  idempotencyKey: string;
  name?: string;
  /** Agent route only: the Project that owns and pays for the Job. */
  projectId?: string;
}

/** Core's `X402JobHire` answer. */
export interface X402JobHire {
  job: AgentJob;
  quotedCredits: number | null;
  chargedCredits: number | null;
  httpStatus: number | null;
  contentType: string | null;
  result: string | null;
}

function parseX402JobHire(input: unknown): X402JobHire {
  const record = asRecord(parseApiResponse<unknown>(input).data);
  return {
    job: parseAgentJob(record.job),
    quotedCredits: nullableNumber(record.quotedCredits),
    chargedCredits: nullableNumber(record.chargedCredits),
    httpStatus: nullableNumber(record.httpStatus),
    contentType: nullableString(record.contentType),
    result: nullableString(record.result),
  };
}

/** Hires a listed x402 agent as the signed-in person. Spends credits. */
export async function createAgentX402Job(
  client: CoreHttpClient,
  agentId: string,
  request: X402JobRequest,
  signal?: AbortSignal,
): Promise<X402JobHire> {
  requireId(agentId, "agentId");
  return parseX402JobHire(
    await client.post<unknown>(
      `/v1/agents/${encodeURIComponent(agentId)}/x402-jobs`,
      request,
      signal,
    ),
  );
}

/** Hires a listed x402 agent on a Task as its Coworker. Spends the Task owner's credits. */
export async function createTaskX402Job(
  client: CoreHttpClient,
  taskId: string,
  agentId: string,
  request: X402JobRequest,
  signal?: AbortSignal,
): Promise<X402JobHire> {
  requireId(taskId, "taskId");
  requireId(agentId, "agentId");
  return parseX402JobHire(
    await client.post<unknown>(
      `/v1/tasks/${encodeURIComponent(taskId)}/x402-jobs`,
      { ...request, agentId },
      signal,
    ),
  );
}
