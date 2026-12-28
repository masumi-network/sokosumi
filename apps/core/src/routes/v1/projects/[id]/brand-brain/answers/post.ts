import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { requireFirstPartyUserAuthContext } from "@/middleware/auth";
import {
  brandBrainProjectParamsSchema,
  brandBrainSchema,
} from "@/schemas/brand-brain.schema";
import { questionAnswerRequestSchema } from "@/schemas/question-answer.schema";
import {
  answerBrandBrainQuestion,
  getBrandBrain,
} from "@/services/brand-brain.service";

import { requireWorkspaceProject } from "../../access";
import { mapBrandBrainForApi } from "../context";

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/{id}/brand-brain/answers",
    operationId: "answerProjectBrandBrainQuestion",
    tags: ["Projects"],
    description:
      "A member answers a Brand Brain question in a first-party session. Yes confirms the statement, no records a correction, and unsure keeps the note with the question without confirming it.",
    request: {
      params: brandBrainProjectParamsSchema,
      body: {
        required: true,
        content: {
          "application/json": { schema: questionAnswerRequestSchema },
        },
      },
    },
    responses: {
      200: jsonSuccessResponse(brandBrainSchema, "Answer saved"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found, or no such question"),
      409: jsonErrorResponse("CMO project is read-only"),
    },
  }),
);

export default function mount(app: Pick<OpenAPIHonoWithAuth, "openapi">) {
  app.openapi(route, async (c) => {
    const { userId } = requireFirstPartyUserAuthContext(c.var.authContext);
    const { projectId } = await requireWorkspaceProject(
      c,
      c.req.valid("param").id,
      userId,
    );
    await answerBrandBrainQuestion(projectId, c.req.valid("json"));
    return ok(c, mapBrandBrainForApi(await getBrandBrain(projectId)));
  });
}
