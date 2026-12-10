import { createRoute, z } from "@hono/zod-openapi";
import { tableValuesSchema } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import { draftTableRowFromText } from "@/helpers/data-table-row-from-text";
import {
  aiBudgetUnavailable,
  forbidden,
  serviceUnavailable,
} from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { AiGatewayBudgetError } from "@/lib/ai-gateway-budget";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { isPersonSession } from "@/middleware/auth";
import { tableActor } from "./context";

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/{id}/row-from-text",
    tags: ["Tables"],
    description:
      "Reads pasted text into a draft row for this table's columns. Nothing is saved: the person checks the draft and adds it with the rows batch.",
    request: {
      params: z.object({ id: z.uuid() }),
      body: {
        content: {
          "application/json": {
            schema: z.object({ text: z.string().trim().min(1).max(8000) }),
          },
        },
      },
    },
    responses: {
      200: jsonSuccessResponse(
        z.object({ values: tableValuesSchema }),
        "Draft row",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not found"),
      422: jsonErrorResponse("Invalid input"),
      503: jsonErrorResponse("Service Unavailable"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    // A free model call on the shared AI Gateway budget: a person at the
    // keyboard only, so no agent loop can drain it.
    if (!isPersonSession(c.var.authContext))
      throw forbidden("Only a person can read text into a row");
    const actor = await tableActor(c);
    try {
      const values = await draftTableRowFromText(
        actor,
        c.req.valid("param").id,
        c.req.valid("json").text,
      );
      return ok(c, { values });
    } catch (error) {
      if (error instanceof HTTPException) throw error;
      if (error instanceof AiGatewayBudgetError)
        throw aiBudgetUnavailable(error);
      throw serviceUnavailable("Could not read that text. Try again.");
    }
  });
}
