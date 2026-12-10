import { createRoute, z } from "@hono/zod-openapi";
import { createAgentClient } from "@sokosumi/masumi";
import { inputSchemaSchema } from "@sokosumi/masumi/schemas";
import { toMasumiAgent } from "@/helpers/agent";
import { notFound, unprocessableEntity } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { getAgentEndpoint } from "@/lib/agent-catalog/endpoint";
import { getInferableInputIds } from "@/lib/agent-catalog/inferable-inputs";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";

const params = z.object({
  id: z.string().openapi({
    param: { name: "id", in: "path" },
    example: "cmaeygqwa000e8i0s9s7wif8i",
  }),
});

const inferableInputsSchema = z
  .object({
    inputIds: z.array(z.string()).openapi({
      description:
        "Ids of the agent's inputs a Coworker can work out from the Task, so a brief need not ask for them",
    }),
  })
  .openapi("AgentInferableInputs");

const route = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "get",
    path: "/{id}/inferable-inputs",
    description:
      "Get the agent inputs a Coworker can infer from the Task. Empty when unknown.",
    tags: ["Agents"],
    request: {
      params,
    },
    responses: {
      200: jsonSuccessResponse(
        inferableInputsSchema,
        "Retrieve the inferable inputs for an agent",
      ),
      401: jsonErrorResponse("Unauthorized"),
      404: jsonErrorResponse("Not Found"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");

    const agent = await getAgentEndpoint(c.var.networkScope, id);
    if (!agent) {
      throw notFound("Agent not found");
    }

    const inputSchemaResult = await createAgentClient().fetchAgentInputSchema(
      toMasumiAgent(agent),
    );
    if (inputSchemaResult.isErr()) {
      throw unprocessableEntity(inputSchemaResult.error);
    }

    const inputSchema = inputSchemaSchema.parse(inputSchemaResult.value);
    return ok(c, {
      inputIds: await getInferableInputIds(id, inputSchema),
    });
  });
}
