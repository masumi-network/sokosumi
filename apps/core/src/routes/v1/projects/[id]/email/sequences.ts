import { createRoute, z } from "@hono/zod-openapi";

import {
  jsonErrorResponse,
  jsonPaginatedSuccessResponse,
  jsonSuccessResponse,
} from "@/helpers/openapi";
import { created, empty, ok } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import {
  createEmailEnrollmentRequestSchema,
  createEmailSequenceRequestSchema,
  emailEnrollmentParamsSchema,
  emailEnrollmentSchema,
  emailProjectParamsSchema,
  emailSequenceDetailSchema,
  emailSequenceParamsSchema,
  emailSequenceSchema,
  exitEmailEnrollmentRequestSchema,
  listEmailEnrollmentsQuerySchema,
  listEmailSequencesQuerySchema,
  patchEmailSequenceRequestSchema,
  setEmailSequenceStepsRequestSchema,
} from "@/schemas/email-automation.schema";
import {
  activateEmailSequence,
  createEmailSequence,
  deleteEmailSequence,
  enrollSubscriberInSequence,
  exitEmailEnrollment,
  getEmailSequence,
  listEmailSequenceEnrollments,
  listEmailSequences,
  pauseEmailSequence,
  setEmailSequenceSteps,
  updateEmailSequence,
} from "@/services/email-sequences.service";

import { emailAutomationCreator, emailAutomationScope } from "./context.js";

const listRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/{id}/email/sequences",
    tags: ["Projects"],
    description:
      "List a project's automated drip email sequences with step and active enrollment counts.",
    request: {
      params: emailProjectParamsSchema,
      query: listEmailSequencesQuerySchema,
    },
    responses: {
      200: jsonPaginatedSuccessResponse(
        z.array(emailSequenceSchema),
        "Email sequences",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

const createRouteDef = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/{id}/email/sequences",
    tags: ["Projects"],
    description:
      "Create an automated drip email sequence with trigger rules, stop conditions, and optional initial steps.",
    request: {
      params: emailProjectParamsSchema,
      body: {
        required: true,
        content: {
          "application/json": { schema: createEmailSequenceRequestSchema },
        },
      },
    },
    responses: {
      201: jsonSuccessResponse(
        emailSequenceDetailSchema,
        "Email sequence created",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

const getRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/{id}/email/sequences/{sequenceId}",
    tags: ["Projects"],
    description:
      "Get an email sequence with its ordered steps and enrollment status counts.",
    request: { params: emailSequenceParamsSchema },
    responses: {
      200: jsonSuccessResponse(emailSequenceDetailSchema, "Email sequence"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
    },
  }),
);

const patchRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "patch",
    path: "/{id}/email/sequences/{sequenceId}",
    tags: ["Projects"],
    description:
      "Update an email sequence's name, description, trigger, stop conditions, quiet hours, or status.",
    request: {
      params: emailSequenceParamsSchema,
      body: {
        required: true,
        content: {
          "application/json": { schema: patchEmailSequenceRequestSchema },
        },
      },
    },
    responses: {
      200: jsonSuccessResponse(
        emailSequenceDetailSchema,
        "Email sequence updated",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

const deleteRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "delete",
    path: "/{id}/email/sequences/{sequenceId}",
    tags: ["Projects"],
    description: "Delete a non-active email sequence.",
    request: { params: emailSequenceParamsSchema },
    responses: {
      204: { description: "Email sequence deleted" },
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict"),
    },
  }),
);

const setStepsRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "put",
    path: "/{id}/email/sequences/{sequenceId}/steps",
    tags: ["Projects"],
    description:
      "Replace the ordered steps of an email sequence (delayMinutes, templateId, optional condition).",
    request: {
      params: emailSequenceParamsSchema,
      body: {
        required: true,
        content: {
          "application/json": { schema: setEmailSequenceStepsRequestSchema },
        },
      },
    },
    responses: {
      200: jsonSuccessResponse(
        emailSequenceDetailSchema,
        "Email sequence steps replaced",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

const activateRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/{id}/email/sequences/{sequenceId}/activate",
    tags: ["Projects"],
    description:
      "Activate an email sequence so matching events and enrollments begin sending.",
    request: { params: emailSequenceParamsSchema },
    responses: {
      200: jsonSuccessResponse(
        emailSequenceDetailSchema,
        "Email sequence activated",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict"),
    },
  }),
);

const pauseRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/{id}/email/sequences/{sequenceId}/pause",
    tags: ["Projects"],
    description:
      "Pause an active email sequence. Pending enrollments stop sending until activated again.",
    request: { params: emailSequenceParamsSchema },
    responses: {
      200: jsonSuccessResponse(
        emailSequenceDetailSchema,
        "Email sequence paused",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict"),
    },
  }),
);

const listEnrollmentsRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/{id}/email/sequences/{sequenceId}/enrollments",
    tags: ["Projects"],
    description: "List subscribers enrolled in an email sequence.",
    request: {
      params: emailSequenceParamsSchema,
      query: listEmailEnrollmentsQuerySchema,
    },
    responses: {
      200: jsonPaginatedSuccessResponse(
        z.array(emailEnrollmentSchema),
        "Email sequence enrollments",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

const createEnrollmentRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/{id}/email/sequences/{sequenceId}/enrollments",
    tags: ["Projects"],
    description:
      "Enroll an active subscriber in an active email sequence. Unsubscribed and bounced addresses are blocked.",
    request: {
      params: emailSequenceParamsSchema,
      body: {
        required: true,
        content: {
          "application/json": { schema: createEmailEnrollmentRequestSchema },
        },
      },
    },
    responses: {
      201: jsonSuccessResponse(
        emailEnrollmentSchema,
        "Subscriber enrolled in sequence",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

const exitEnrollmentRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/{id}/email/sequences/{sequenceId}/enrollments/{enrollmentId}/exit",
    tags: ["Projects"],
    description:
      "Exit an enrolled subscriber from a sequence so no further steps send.",
    request: {
      params: emailEnrollmentParamsSchema,
      body: {
        required: true,
        content: {
          "application/json": { schema: exitEmailEnrollmentRequestSchema },
        },
      },
    },
    responses: {
      200: jsonSuccessResponse(emailEnrollmentSchema, "Enrollment exited"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

export function mountEmailSequenceRoutes(
  app: Pick<OpenAPIHonoWithAuth, "openapi">,
): void {
  app.openapi(listRoute, async (c) => {
    const { id } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const result = await listEmailSequences(scope, c.req.valid("query"));
    return ok(
      c,
      z.array(emailSequenceSchema).parse(result.sequences),
      result.pagination,
    );
  });

  app.openapi(createRouteDef, async (c) => {
    const { id } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const sequence = await createEmailSequence(
      scope,
      c.req.valid("json"),
      emailAutomationCreator(c),
    );
    return created(c, emailSequenceDetailSchema.parse(sequence));
  });

  app.openapi(getRoute, async (c) => {
    const { id, sequenceId } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const sequence = await getEmailSequence(scope, sequenceId);
    return ok(c, emailSequenceDetailSchema.parse(sequence));
  });

  app.openapi(patchRoute, async (c) => {
    const { id, sequenceId } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const creator = emailAutomationCreator(c);
    const sequence = await updateEmailSequence(
      scope,
      sequenceId,
      c.req.valid("json"),
      creator.creatorUserId,
    );
    return ok(c, emailSequenceDetailSchema.parse(sequence));
  });

  app.openapi(deleteRoute, async (c) => {
    const { id, sequenceId } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    await deleteEmailSequence(scope, sequenceId);
    return empty(c);
  });

  app.openapi(setStepsRoute, async (c) => {
    const { id, sequenceId } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const sequence = await setEmailSequenceSteps(
      scope,
      sequenceId,
      c.req.valid("json"),
    );
    return ok(c, emailSequenceDetailSchema.parse(sequence));
  });

  app.openapi(activateRoute, async (c) => {
    const { id, sequenceId } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const creator = emailAutomationCreator(c);
    const sequence = await activateEmailSequence(
      scope,
      sequenceId,
      creator.creatorUserId,
    );
    return ok(c, emailSequenceDetailSchema.parse(sequence));
  });

  app.openapi(pauseRoute, async (c) => {
    const { id, sequenceId } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const sequence = await pauseEmailSequence(scope, sequenceId);
    return ok(c, emailSequenceDetailSchema.parse(sequence));
  });

  app.openapi(listEnrollmentsRoute, async (c) => {
    const { id, sequenceId } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const result = await listEmailSequenceEnrollments(
      scope,
      sequenceId,
      c.req.valid("query"),
    );
    return ok(
      c,
      z.array(emailEnrollmentSchema).parse(result.enrollments),
      result.pagination,
    );
  });

  app.openapi(createEnrollmentRoute, async (c) => {
    const { id, sequenceId } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const enrollment = await enrollSubscriberInSequence(
      scope,
      sequenceId,
      c.req.valid("json"),
    );
    return created(c, emailEnrollmentSchema.parse(enrollment));
  });

  app.openapi(exitEnrollmentRoute, async (c) => {
    const { id, sequenceId, enrollmentId } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const { reason } = c.req.valid("json");
    const enrollment = await exitEmailEnrollment(
      scope,
      sequenceId,
      enrollmentId,
      reason,
    );
    return ok(c, emailEnrollmentSchema.parse(enrollment));
  });
}
