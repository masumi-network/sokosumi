import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { getEnv } from "@/config/env";
import { integrationNotConfigured } from "@/helpers/error";
import {
  refuseEvalSocialAccount,
  refuseEvalSocialAccountInPath,
} from "@/lib/evals/eval-social-account";

const API_BASE = "https://api.zernio.com/v2";

export function getZernioAccountId(connectedAccountId: string): string | null {
  return connectedAccountId.startsWith("zernio:")
    ? connectedAccountId.slice("zernio:".length) || null
    : null;
}

export class ZernioApiError extends Error {
  constructor(
    readonly status: number,
    /** v2's `error.code`, such as `post_not_found` or `invalid_resource_state`. */
    readonly code: string | null = null,
  ) {
    super(`Zernio returned HTTP ${status}${code ? ` (${code})` : ""}`);
    this.name = "ZernioApiError";
  }
}

/** The accounts a request body names: its own, or each platform's on a post. */
function zernioAccountIds(body: unknown): string[] {
  const { accountId, platforms } = (body ?? {}) as {
    accountId?: unknown;
    platforms?: unknown;
  };
  return [
    accountId,
    ...(Array.isArray(platforms)
      ? platforms.map(
          (platform) => (platform as { accountId?: unknown })?.accountId,
        )
      : []),
  ].filter((id): id is string => typeof id === "string");
}

const errorEnvelope = z.object({ error: z.object({ code: z.string() }) });

async function errorCodeOf(response: Response): Promise<string | null> {
  try {
    const parsed = errorEnvelope.safeParse(await response.json());
    return parsed.success ? parsed.data.error.code : null;
  } catch {
    return null;
  }
}

export async function zernioRequest(
  path: string,
  options: {
    method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
    body?: unknown;
    signal?: AbortSignal;
    /** Required by v2 on every create and delete; reuse it on a retry. */
    idempotencyKey?: string;
  } = {},
): Promise<unknown> {
  refuseEvalSocialAccountInPath("Zernio", path);
  refuseEvalSocialAccount("Zernio", ...zernioAccountIds(options.body));
  const apiKey = getEnv().ZERNIO_API_KEY;
  if (!apiKey) throw integrationNotConfigured();
  const response = await fetch(`${API_BASE}${path}`, {
    method: options.method ?? "GET",
    redirect: "error",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(options.body !== undefined && { "Content-Type": "application/json" }),
      ...(options.idempotencyKey && {
        "Idempotency-Key": options.idempotencyKey,
      }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal ?? AbortSignal.timeout(30_000),
  });
  if (options.method === "DELETE" && response.status === 404) return null;
  if (!response.ok)
    throw new ZernioApiError(response.status, await errorCodeOf(response));
  if (response.status === 204) return null;
  const text = await response.text();
  const result: unknown = text ? JSON.parse(text) : null;
  if (options.method === "DELETE" && response.status === 202) {
    await waitForZernioJob(result, options.signal);
    return null;
  }
  return result;
}

const job = z.object({
  id: z.string().min(1),
  status: z.enum(["queued", "running", "succeeded", "failed"]),
});

export class ZernioJobFailedError extends Error {
  constructor(readonly jobId: string) {
    super(`Zernio job ${jobId} failed`);
    this.name = "ZernioJobFailedError";
  }
}

/** Follows a 202 job answer until it ends; throws when it failed. */
export async function waitForZernioJob(
  answer: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  let result = answer;
  let current = job.parse(result);
  for (
    let polls = 0;
    current.status === "queued" || current.status === "running";
    polls++
  ) {
    if (polls === 60) throw new ZernioJobFailedError(current.id);
    await delay(2_000, undefined, { signal });
    result = await zernioRequest(`/jobs/${encodeURIComponent(current.id)}`, {
      signal,
    });
    current = job.parse(result);
  }
  if (current.status === "failed") throw new ZernioJobFailedError(current.id);
  return result;
}
