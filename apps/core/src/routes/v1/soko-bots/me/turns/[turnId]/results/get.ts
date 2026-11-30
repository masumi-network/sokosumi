import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { createNetworkScope, type NetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { EnvVariables, OpenAPIHonoWithAuth } from "@/lib/hono";
import { isPreprodOn } from "@/lib/network";
import { requireUserAuthContext } from "@/middleware/auth";
import { requestPreprodScope } from "@/middleware/network-scope";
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
    403: jsonErrorResponse("Forbidden"),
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
  // A refused Network scope answers its refusal here, before any card is read.
  void c.var.networkScope.network;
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
    // A Preprod request the Network middleware let through sees Preprod's
    // turns, on its own scope; every other request Mainnet's (null too), as
    // origin/main shows every turn. The other Network's turn is one the
    // caller cannot see: origin/main's answer for that.
    const preprodScope = requestPreprodScope(c);
    if (turn.network === "preprod") {
      // A refusing Preprod scope answers its refusal (a key the header
      // contradicts, no Preprod access) when it is read here.
      if (!preprodScope && c.var.networkScope.network !== "preprod")
        throw notFound("Result unavailable");
      turnScope = preprodScope;
    } else if (preprodScope) throw notFound("Result unavailable");
    // A Mainnet or legacy turn's cards read on Mainnet, whatever they say.
    else turnScope = createNetworkScope("mainnet");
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
