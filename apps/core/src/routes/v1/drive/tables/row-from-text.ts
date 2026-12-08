import { createRoute, z } from "@hono/zod-openapi";
import { tableValuesSchema } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import {
  draftTableRowFromText,
  MAX_ROW_TEXT_CHARS,
} from "@/helpers/data-table-row-from-text";
import {
  aiBudgetUnavailable,
  forbidden,
  serviceUnavailable,
  tooManyRequests,
} from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { AiGatewayBudgetError } from "@/lib/ai-gateway-budget";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { consumeRollingRedisRateLimit } from "@/lib/redis-rate-limit";
import { isPersonSession } from "@/middleware/auth";
import { tableActor } from "./context";

/**
 * Each read is a free model call on the shared AI Gateway budget, so one
 * person gets a few a minute (which also bounds how many run at once, at
 * most 25 s each) and a ceiling an hour. Unlike the auth limits, this one
 * fails closed: no counted slot, no model call.
 */
const LIMITS = [
  { window: "minute", ms: 60_000, max: 5 },
  { window: "hour", ms: 3_600_000, max: 60 },
] as const;
/** A cold instance's Redis connection is usually ready this soon. */
const CONNECT_WAIT_MS = 500;

async function takeSlot(key: string, ms: number, max: number) {
  const waitMs = await consumeRollingRedisRateLimit(key, ms, max);
  if (typeof waitMs === "number") return waitMs;
  await new Promise((resolve) => setTimeout(resolve, CONNECT_WAIT_MS));
  return consumeRollingRedisRateLimit(key, ms, max);
}

async function limitReads(userId: string): Promise<void> {
  for (const { window, ms, max } of LIMITS) {
    const waitMs = await takeSlot(
      `tables:row-from-text:${window}:${userId}`,
      ms,
      max,
    );
    if (typeof waitMs !== "number")
      throw serviceUnavailable("Reading text is busy. Try again in a moment.", {
        retryAfterSeconds: 5,
      });
    if (waitMs > 0)
      throw tooManyRequests("Too many reads. Try again in a moment.", {
        retryAfterSeconds: Math.ceil(waitMs / 1_000),
      });
  }
}

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/{id}/row-from-text",
    tags: ["Tables"],
    description:
      "Reads pasted text into a draft row for this table's columns. Nothing is saved: the person checks the draft and adds it with the rows batch.",
    request: {
      params: z.object({ id: z.uuid() }),
      body: {
        content: {
          "application/json": {
            schema: z.object({
              text: z.string().trim().min(1).max(MAX_ROW_TEXT_CHARS),
            }),
          },
        },
      },
    },
    responses: {
      200: jsonSuccessResponse(
        z.object({ values: tableValuesSchema }),
        "Draft row",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not found"),
      409: jsonErrorResponse("Archived table"),
      422: jsonErrorResponse("Invalid input"),
      429: jsonErrorResponse("Too many reads; try again later"),
      503: jsonErrorResponse("Service Unavailable"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    // A free model call on the shared AI Gateway budget: a person at the
    // keyboard only, so no agent loop can drain it.
    if (!isPersonSession(c.var.authContext))
      throw forbidden("Only a person can read text into a row");
    await limitReads(c.var.authContext.userId);
    const actor = await tableActor(c);
    try {
      const values = await draftTableRowFromText(
        actor,
        c.req.valid("param").id,
        c.req.valid("json").text,
      );
      return ok(c, { values });
    } catch (error) {
      if (error instanceof HTTPException) throw error;
      if (error instanceof AiGatewayBudgetError)
        throw aiBudgetUnavailable(error);
      throw serviceUnavailable("Could not read that text. Try again.");
    }
  });
}
