import { createRoute } from "@hono/zod-openapi";
import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { isUserAuthContext } from "@/middleware/auth";
import {
  brandBrainProjectParamsSchema,
  brandBrainRequestSchema,
  brandBrainSchema,
} from "@/schemas/brand-brain.schema";
import { getBrandBrain, saveBrandBrain } from "@/services/brand-brain.service";
import { trySeedProjectTrendWatchlist } from "@/services/trend-watchlist.service";

import { requireWorkspaceProject } from "../access";
import { mapBrandBrainForApi } from "./context";

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "put",
    path: "/{id}/brand-brain",
    operationId: "updateProjectBrandBrain",
    tags: ["Projects"],
    description:
      "Saves the Project's Brand Brain. Each profile section sent replaces its own; the members' answers to its questions are kept. Editing leaves the confirmation as it was.",
    request: {
      params: brandBrainProjectParamsSchema,
      body: {
        required: true,
        content: { "application/json": { schema: brandBrainRequestSchema } },
      },
    },
    responses: {
      200: jsonSuccessResponse(brandBrainSchema, "Brand Brain saved"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("CMO project is read-only"),
    },
  }),
);

export default function mount(app: Pick<OpenAPIHonoWithAuth, "openapi">) {
  app.openapi(route, async (c) => {
    const { userId } = await requireAuthorizedUserContext(c.var.authContext);
    const { projectId } = await requireWorkspaceProject(
      c,
      c.req.valid("param").id,
      userId,
    );
    const auth = c.var.authContext;
    const member =
      isUserAuthContext(auth) &&
      (auth.authenticationMethod === "session" ||
        (auth.authenticationMethod === "oauth" && auth.firstPartyClient));
    await saveBrandBrain(projectId, c.req.valid("json"), undefined, {
      by: member ? "member" : "cuso",
    });
    await trySeedProjectTrendWatchlist(projectId);
    return ok(c, mapBrandBrainForApi(await getBrandBrain(projectId)));
  });
}
