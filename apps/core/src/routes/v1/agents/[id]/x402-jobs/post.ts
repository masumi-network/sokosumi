import { createRoute } from "@hono/zod-openapi";

import { createNetworkScope } from "@/lib/db/network-scope";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireOwnerUserContext } from "@/middleware/auth";
import { paymentScope } from "@/middleware/network-scope";
import { requireWorkspaceContext } from "@/middleware/workspace";
import {
  limitX402JobBody,
  x402JobParams,
  x402JobRequestBody,
  x402JobResponse,
  x402JobResponses,
} from "@/routes/v1/x402-job-route";
import { createX402JobRequestSchema } from "@/schemas/x402-job.schema";
import { requireNotCmoProject } from "@/services/cmo-cuso.service";
import { hireX402Job } from "@/services/x402-job.service";

const route = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "post",
    path: "/{id}/x402-jobs",
    description:
      "Hire a listed x402 agent as a Job. User API keys and sessions only; coworkers use POST /tasks/{id}/x402-jobs. Core calls the resource, verifies its 402 against the agent's registered x402 payment source, signs the payment, charges the key owner or the X-Organization-Slug organization, replays the call, and stores the answer on the Job. Nothing is charged when a step before the charge fails. After the charge, the charge stands: a failed paid call is a FAILED Job. Only when the seller never settles the payment is the charge refunded, after the payment authorization expires. Repeating the idempotencyKey returns the same Job.",
    tags: ["Agents"],
    request: {
      params: x402JobParams,
      body: x402JobRequestBody(createX402JobRequestSchema),
    },
    responses: x402JobResponses,
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  limitX402JobBody(app, "/:id/x402-jobs");

  app.openapi(route, async (c) => {
    // Owner-only: a coworker or Soko Bot hires through its Task.
    const userContext = requireOwnerUserContext(c.var.authContext);
    const workspaceContext = requireWorkspaceContext(c.var.workspaceContext);
    const { id: agentId } = c.req.valid("param");
    const request = c.req.valid("json");
    if (request.projectId) {
      await requireNotCmoProject(
        request.projectId,
        workspaceContext.workspaceId,
      );
    }

    const result = await hireX402Job({
      catalogScope: createNetworkScope("mainnet"),
      agentId,
      request,
      owner: {
        ownerId: userContext.userId,
        organizationId: userContext.organizationId,
        workspaceId: workspaceContext.workspaceId,
      },
      creator: { kind: "user", userId: userContext.userId },
      taskId: null,
      // The payer owns the key: two members of a paying organization share it.
      keyScope: userContext.organizationId
        ? `org:${userContext.organizationId}`
        : `user:${userContext.userId}`,
      paymentScope: (payloadNetwork, billed, db) =>
        paymentScope(c, { payloadNetwork, billed, db }),
    });
    return x402JobResponse(c, result);
  });
}
