import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { rethrow } from "@/routes/v1/cmo/helpers";
import {
  cmoAdBudgetRequestSchema,
  cmoAdBudgetStartedSchema,
  cmoProjectParamsSchema,
} from "@/schemas/cmo.schema";
import { setCmoAdBudget } from "@/services/cmo-strategy.service";

const route = createRoute({
  method: "post",
  path: "/projects/{projectId}/strategy/ads",
  operationId: "setCmoAdBudgetForProject",
  tags: ["CMO"],
  description:
    "The owner's monthly budget for fully managed (Google) ads, in US dollars; their own Meta ad account has a budget of its own. Stored as theirs (Cuso keeps it), then Cuso re-plans the ads around it; while he is busy with the strategy it waits and he plans it when that turn ends. Zero leaves paid ads out; when the plan already has none, only the answer is kept, with no re-plan.",
  request: {
    params: cmoProjectParamsSchema,
    body: {
      content: { "application/json": { schema: cmoAdBudgetRequestSchema } },
    },
  },
  responses: {
    201: jsonSuccessResponse(
      cmoAdBudgetStartedSchema,
      "Cuso is re-planning, or will once his current turn ends; no turn for a no the plan already follows",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Cuso is not hired yet"),
    409: jsonErrorResponse("There is no strategy yet"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { userId } = requireUserAuthContext(c.var.authContext);
    const { projectId } = c.req.valid("param");
    const started = await setCmoAdBudget({
      userId,
      projectId,
      ...c.req.valid("json"),
    }).catch(rethrow);
    return created(c, cmoAdBudgetStartedSchema.parse(started));
  });
}
