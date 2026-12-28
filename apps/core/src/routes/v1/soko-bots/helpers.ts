import { z } from "@hono/zod-openapi";
import { isRetiredSokoBotSystemSchedule } from "@sokosumi/soko-bot";
import type { Context, Next } from "hono";
import { getEnv } from "@/config/env";
import {
  conflict,
  forbidden,
  notFound,
  serviceUnavailable,
  unprocessableEntity,
} from "@/helpers/error";
import type { EnvVariables } from "@/lib/hono";
import { isSokoBotAuthContext, isUserAuthContext } from "@/middleware/auth";
import { cursorPaginationQuerySchema } from "@/schemas/pagination.schema";
import { SokoBotIntegrationError } from "@/services/composio-integration-tools.service";
import { getSokoBotAvailability } from "@/services/soko-bot-availability.service";
import { SokoBotBillingAccessError } from "@/services/soko-bot-billing.service";
import {
  SokoBotBusyError,
  SokoBotIdempotencyConflictError,
  SokoBotNotFoundError,
  SokoBotRetryableStartError,
  SokoBotStartAbortedError,
  SokoBotValidationError,
  sokoBotControlPlane,
} from "@/services/soko-bot-control-plane.service";
import {
  SokoBotRuntimeAuthorizationError,
  SokoBotRuntimeConflictError,
  SokoBotRuntimeValidationError,
} from "@/services/soko-bot-runtime.service";
import type { getSokoBotState } from "@/services/soko-bot-state.service";

export const sokoBotPaginationQuerySchema = cursorPaginationQuerySchema.extend({
  cursor: z.string().uuid().optional(),
});

export const turnParams = z.object({
  turnId: z
    .string()
    .uuid()
    .openapi({ param: { name: "turnId", in: "path" } }),
});

export const scheduleParams = z.object({
  scheduleId: z
    .string()
    .uuid()
    .openapi({ param: { name: "scheduleId", in: "path" } }),
});

export const decisionParams = z.object({
  decisionId: z
    .string()
    .uuid()
    .openapi({ param: { name: "decisionId", in: "path" } }),
});

export const providerParamSchema = z.object({ provider: z.string().min(1) });

/**
 * Kill switch and actor check. Lives on the router so a new endpoint cannot
 * be added outside it.
 */
export async function sokoBotRouteGate(
  c: Context<EnvVariables>,
  next: Next,
): Promise<void> {
  if (!getEnv().SOKO_BOT_ENABLED) throw notFound("Soko Bot is not enabled");
  // 503 rather than 404: the feature exists and is coming back, and the
  // console tells the owner that rather than pretending it was never there.
  const availability = await getSokoBotAvailability();
  if (availability.disabled) {
    throw serviceUnavailable(
      availability.disabledReason ??
        "Soko Bot is temporarily disabled by an administrator",
      {
        kind: "soko-bot-disabled",
        reportToSentry: false,
      },
    );
  }
  // Every handler here needs a person or a bot actor; a coworker key or
  // anything added later that is neither must not reach them.
  const auth = c.var.authContext;
  if (!isSokoBotAuthContext(auth) && !isUserAuthContext(auth)) {
    throw notFound("Soko Bot is not enabled");
  }
  await next();
}

export function mapBot(bot: Awaited<ReturnType<typeof getSokoBotState>>) {
  if (!bot) return null;
  const {
    meetingPrepInBrief,
    meetingGuestResearch,
    meetingResearchCredits,
    ...rest
  } = bot;
  return {
    ...rest,
    // The retired meeting-prep rhythm: its rows stay for history, disabled.
    schedules: bot.schedules.filter(
      (schedule) => !isRetiredSokoBotSystemSchedule(schedule.systemKey),
    ),
    meetingPrep: {
      inBrief: meetingPrepInBrief,
      guestResearch: meetingGuestResearch,
      researchCredits: meetingResearchCredits,
    },
    joinsTeamStandup: bot.leftTeamStandupAt === null,
    leftTeamStandupAt: undefined,
    memory: bot.memoryRevisions[0] ?? null,
    memoryRevisions: undefined,
  };
}

type TurnWithAttribution = Awaited<
  ReturnType<typeof sokoBotControlPlane.listTurns>
>["turns"][number];

/**
 * Flatten the mention → message → room chain into `chatRoom`, and the
 * schedule run into `schedule`. The teammate who asked (`askedBy`) is
 * `requestedBy` on the wire.
 */
export function mapTurn<T extends Partial<TurnWithAttribution>>(
  turn: T & { toolCalls?: readonly { errorDetail: string | null }[] },
) {
  const { askedBy, chatMention, scheduleRun, toolCalls, ...rest } = turn;
  return {
    ...rest,
    errorDetail: null,
    ...(toolCalls && {
      toolCalls: toolCalls.map((call) => ({ ...call, errorDetail: null })),
    }),
    chatRoom: chatMention?.message?.room ?? null,
    schedule: scheduleRun?.schedule ?? null,
    requestedBy: askedBy,
  };
}

export function mapControlPlaneError(error: unknown): never {
  if (error instanceof SokoBotBillingAccessError)
    throw forbidden(error.message);
  if (error instanceof SokoBotNotFoundError) throw notFound(error.message);
  if (error instanceof SokoBotBusyError) throw conflict(error.message);
  if (
    error instanceof SokoBotStartAbortedError ||
    error instanceof SokoBotIdempotencyConflictError ||
    error instanceof SokoBotRetryableStartError
  ) {
    throw conflict(error.message);
  }
  if (error instanceof SokoBotValidationError) {
    throw unprocessableEntity(error.message);
  }
  if (error instanceof SokoBotRuntimeConflictError)
    throw conflict(error.message);
  if (error instanceof SokoBotRuntimeAuthorizationError)
    throw forbidden(error.message);
  if (error instanceof SokoBotRuntimeValidationError) {
    throw unprocessableEntity(error.message);
  }
  throw error;
}

export async function mapIntegrationError(error: unknown): Promise<never> {
  if (error instanceof SokoBotIntegrationError) {
    if (error.kind === "NOT_CONFIGURED" || error.kind === "NOT_FOUND")
      throw notFound(error.message);
    if (error.kind === "UNKNOWN_PROVIDER") throw notFound(error.message);
    throw unprocessableEntity(error.message);
  }
  const {
    ComposioError,
    ComposioToolkitNotFoundError,
    ComposioToolNotFoundError,
  } = await import("@composio/core");
  if (
    error instanceof ComposioToolNotFoundError ||
    error instanceof ComposioToolkitNotFoundError
  ) {
    throw notFound(`Composio: ${error.message}`);
  }
  if (error instanceof ComposioError) {
    throw unprocessableEntity(`Composio: ${error.message}`);
  }
  throw error;
}
