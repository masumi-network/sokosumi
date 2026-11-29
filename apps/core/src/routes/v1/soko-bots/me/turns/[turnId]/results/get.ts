import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { NetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { EnvVariables, OpenAPIHonoWithAuth } from "@/lib/hono";
import { isPreprodOn } from "@/lib/network";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import { chatResultPreviewSchema } from "@/schemas/chat-result-preview.schema";
import {
  collectTurnResultSnapshots,
  hydrateChatResultSnapshots,
} from "@/services/chat-result-preview.service";
import {
  requireReachableSokoBot,
  sokoBotIdParams,
} from "../../../../bot-selector.js";
import { turnParams } from "../../../../helpers";

const spec = {
  method: "get" as const,
  tags: ["Soko Bots"],
  responses: {
    200: jsonSuccessResponse(
      z.array(chatResultPreviewSchema),
      "Authorized recorded turn results",
    ),
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
  },
};

const route = createRoute({
  ...spec,
  path: "/me/turns/{turnId}/results",
  operationId: "getMySokoBotTurnResults",
  request: { params: turnParams },
});

const byIdRoute = createRoute({
  ...spec,
  path: "/{sokoBotId}/turns/{turnId}/results",
  operationId: "getSokoBotTurnResults",
  request: { params: turnParams.extend(sokoBotIdParams.shape) },
});

/** Each result is still authorized for the viewer when it is hydrated. */
async function handle(
  c: Context<EnvVariables>,
  turnId: string,
  sokoBotId?: string,
) {
  c.header("Cache-Control", "private, no-store");
  const auth = requireUserAuthContext(c.var.authContext);
  const owner = sokoBotId
    ? {
        sokoBotId: (
          await requireReachableSokoBot(
            auth.userId,
            requireWorkspaceContext(c.var.workspaceContext).workspaceId,
            sokoBotId,
          )
        ).id,
      }
    : // The caller's own bot, never a shared bot they asked once.
      { requestedByUserId: auth.userId, sokoBot: { userId: auth.userId } };
  const where = { id: turnId, ...owner, status: "COMPLETED" as const };
  // While Preprod is off this is origin/main's lookup; while it is on the
  // stored turn's Network decides, never its cards' tags.
  const turn = isPreprodOn()
    ? await prisma.sokoBotTurn.findFirst({
        where,
        select: { id: true, network: true },
      })
    : await prisma.sokoBotTurn.findFirst({ where, select: { id: true } });
  if (!turn) throw notFound("Result unavailable");
  let turnScope: NetworkScope | undefined;
  if ("network" in turn) {
    // The request's own scope: one that refuses answers its refusal.
    const requestScope = c.var.networkScope;
    const network = requestScope.network;
    // On the other Network the turn is one this caller cannot see (null is
    // a Mainnet turn): origin/main's answer for that.
    if ((turn.network === "preprod" ? "preprod" : "mainnet") !== network)
      throw notFound("Result unavailable");
    if (network === "preprod") turnScope = requestScope;
  }
  return ok(
    c,
    await hydrateChatResultSnapshots(
      await collectTurnResultSnapshots(turn.id),
      auth.userId,
      undefined,
      turnScope,
    ),
  );
}

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, (c) => handle(c, c.req.valid("param").turnId));
}

export function mountById(app: OpenAPIHonoWithAuth) {
  app.openapi(byIdRoute, (c) => {
    const { turnId, sokoBotId } = c.req.valid("param");
    return handle(c, turnId, sokoBotId);
  });
}
