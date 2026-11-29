import {
  ComposioError,
  ComposioToolkitNotFoundError,
  ComposioToolNotFoundError,
} from "@composio/core";
import { z } from "@hono/zod-openapi";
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
import { readQuoteFromMetadata } from "@/routes/v1/chats/rooms/helpers";
import { cursorPaginationQuerySchema } from "@/schemas/pagination.schema";
import {
  roomMessagePromptText,
  withAttachmentNote,
} from "@/services/chat-room-mention-context";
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
  return {
    ...bot,
    joinsTeamStandup: bot.leftTeamStandupAt === null,
    leftTeamStandupAt: undefined,
    memory: bot.memoryRevisions[0] ?? null,
    memoryRevisions: undefined,
  };
}

type TurnWithAttribution = Awaited<
  ReturnType<typeof sokoBotControlPlane.listTurns>
>["turns"][number];

type AskingMessage = NonNullable<
  NonNullable<TurnWithAttribution["chatMention"]>["message"]
>;

/**
 * The person's own words, from the turn's stored prompt. Dispatch ends that
 * prompt with what the asking message said (its quote, its text, a note on
 * its files); rebuilt from the message, the same words must still end it.
 * Then the message's text is shown, which is part of the prompt every viewer
 * of the turn already reads. Anything else shows no message text: `changed`
 * when the message was edited or deleted, which is why it no longer matches;
 * otherwise the prompt stays as it was.
 */
function askedFrom(
  userMessage: string | undefined,
  message: Partial<AskingMessage> | null | undefined,
): { askedMessage: string | null; askedMessageChanged: boolean } {
  const none = { askedMessage: null, askedMessageChanged: false };
  if (!message || userMessage === undefined) return none;
  const content = message.content ?? "";
  const said = withAttachmentNote(
    roomMessagePromptText(content, readQuoteFromMetadata(message.metadata)),
    content,
  ).trim();
  if (said && userMessage.endsWith(said)) {
    return { ...none, askedMessage: content.trim() || said };
  }
  const changed = message.deletedAt != null || message.editedAt != null;
  return { ...none, askedMessageChanged: changed };
}

/**
 * Flatten the mention → message → room chain into `chatRoom` (and the
 * message itself into `askedMessage`), and the
 * schedule run into `schedule`. The teammate who asked (`askedBy`) is
 * `requestedBy` on the wire.
 */
export function mapTurn<T extends Partial<TurnWithAttribution>>(
  turn: T & { toolCalls?: readonly { errorDetail: string | null }[] },
) {
  const { askedBy, chatMention, scheduleRun, toolCalls, ...rest } = turn;
  const room = chatMention?.message?.room;
  return {
    ...rest,
    errorDetail: null,
    ...(toolCalls && {
      toolCalls: toolCalls.map((call) => ({ ...call, errorDetail: null })),
    }),
    chatRoom: room ? { id: room.id, name: room.name, kind: room.kind } : null,
    ...askedFrom(turn.userMessage, chatMention?.message),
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

export function mapIntegrationError(error: unknown): never {
  if (
    error instanceof ComposioToolNotFoundError ||
    error instanceof ComposioToolkitNotFoundError
  ) {
    throw notFound(`Composio: ${error.message}`);
  }
  if (error instanceof ComposioError) {
    throw unprocessableEntity(`Composio: ${error.message}`);
  }
  if (error instanceof SokoBotIntegrationError) {
    if (error.kind === "NOT_CONFIGURED" || error.kind === "NOT_FOUND")
      throw notFound(error.message);
    if (error.kind === "UNKNOWN_PROVIDER") throw notFound(error.message);
    throw unprocessableEntity(error.message);
  }
  throw error;
}
