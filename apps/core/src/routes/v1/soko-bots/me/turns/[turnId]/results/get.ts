import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import type { EnvVariables, OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { resolveCallerNetwork } from "@/middleware/network-scope";
import { requireWorkspaceContext } from "@/middleware/workspace";
import { chatResultPreviewSchema } from "@/schemas/chat-result-preview.schema";
import {
  collectTurnResultSnapshots,
  hydrateChatResultSnapshots,
  preloadChatResultHydration,
  turnResultSnapshots,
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
  const turn = await prisma.sokoBotTurn.findFirst({
    where: { id: turnId, ...owner, status: "COMPLETED" },
    select: { id: true, network: true },
  });
  if (!turn) throw notFound("Result unavailable");
  // The stored turn's Network decides, never its cards' tags: on the other
  // Network the turn is one this caller cannot see (null is a Mainnet turn).
  if (
    (turn.network === "preprod" ? "preprod" : "mainnet") !==
    resolveCallerNetwork(c).network
  )
    throw notFound("Result unavailable");
  const { snapshots, preprod } = turnResultSnapshots(
    await collectTurnResultSnapshots(turn.id),
    {
      network: turn.network,
      // Read only for a Preprod turn: a Mainnet turn's lookup stays main's.
      preprodGeneration:
        turn.network === "preprod"
          ? ((
              await prisma.sokoBotTurn.findUnique({
                where: { id: turn.id },
                select: { preprodGeneration: true },
              })
            )?.preprodGeneration ?? null)
          : null,
    },
  );
  return ok(
    c,
    await hydrateChatResultSnapshots(
      snapshots,
      auth.userId,
      await preloadChatResultHydration(snapshots, auth.userId, prisma, preprod),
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
