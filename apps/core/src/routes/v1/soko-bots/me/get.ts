import { createRoute } from "@hono/zod-openapi";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { preprodViewerFromAuth } from "@/helpers/soko-bot-delegation-job";
import { ME_SOKO_BOT } from "@/helpers/soko-bot-resolver";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import {
  isPersonalSokoBotAuthContext,
  isSokoBotAuthContext,
  isUserAuthContext,
  requireUserAuthContext,
} from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import { sokoBotStateSchema } from "@/schemas/soko-bot-scope.schema";
import {
  getSokoBotLastFailure,
  getSokoBotState,
  listSharedSokoBots,
} from "@/services/soko-bot-state.service";
import { sokoBotIdParams, sokoBotIdSelector } from "../bot-selector.js";
import { mapBot } from "../helpers.js";

const responses = {
  200: jsonSuccessResponse(sokoBotStateSchema, "Soko Bot state"),
  401: jsonErrorResponse("Unauthorized"),
  403: jsonErrorResponse("Forbidden"),
  404: jsonErrorResponse("Not Found"),
};

const getMeRoute = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "get",
    path: "/me",
    operationId: "getMySokoBot",
    tags: ["Soko Bots"],
    responses: {
      200: jsonSuccessResponse(
        sokoBotStateSchema,
        "Current user's Soko Bot state, and the shared bots they can reach",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
    },
  }),
);

const getByIdRoute = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "get",
    path: "/{sokoBotId}",
    operationId: "getSokoBot",
    tags: ["Soko Bots"],
    request: { params: sokoBotIdParams },
    responses,
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(getMeRoute, async (c) => {
    const authContext = c.var.authContext;
    const auth = isPersonalSokoBotAuthContext(authContext)
      ? authContext
      : requireUserAuthContext(authContext);
    const workspace = requireWorkspaceContext(c.var.workspaceContext);
    const viewer = isUserAuthContext(authContext)
      ? preprodViewerFromAuth(authContext)
      : null;
    const bot =
      viewer === null
        ? await getSokoBotState(
            auth.userId,
            workspace.workspaceId,
            ME_SOKO_BOT,
            null,
          )
        : await getSokoBotState(auth.userId, workspace.workspaceId);
    if (
      isSokoBotAuthContext(authContext) &&
      bot?.id !== authContext.sokoBotId
    ) {
      throw notFound("Soko Bot not found");
    }
    // A Soko Bot's own key gets no list; a member always does.
    const sharedBots = isUserAuthContext(authContext)
      ? await listSharedSokoBots(auth.userId, workspace.workspaceId)
      : undefined;
    // Home links a failed bot to what failed; only a member reads it.
    const lastFailure =
      isUserAuthContext(authContext) && bot?.status === "ERROR"
        ? await getSokoBotLastFailure(bot.id, auth.userId)
        : undefined;
    return ok(
      c,
      sokoBotStateSchema.parse({
        sokoBot: mapBot(bot),
        ...(sharedBots ? { sharedBots } : {}),
        ...(lastFailure !== undefined ? { lastFailure } : {}),
      }),
    );
  });
}

export function mountById(app: OpenAPIHonoWithAuth) {
  app.openapi(getByIdRoute, async (c) => {
    const auth = requireUserAuthContext(c.var.authContext);
    const workspace = requireWorkspaceContext(c.var.workspaceContext);
    const selector = sokoBotIdSelector(c.req.valid("param"));
    const viewer = preprodViewerFromAuth(auth);
    const bot =
      viewer === null
        ? await getSokoBotState(
            auth.userId,
            workspace.workspaceId,
            selector,
            null,
          )
        : await getSokoBotState(auth.userId, workspace.workspaceId, selector);
    if (!bot) throw notFound("Soko Bot not found");
    return ok(c, sokoBotStateSchema.parse({ sokoBot: mapBot(bot) }));
  });
}
