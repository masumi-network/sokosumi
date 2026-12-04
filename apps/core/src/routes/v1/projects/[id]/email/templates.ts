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
  createEmailTemplateRequestSchema,
  emailProjectParamsSchema,
  emailTemplateParamsSchema,
  emailTemplateSchema,
  listEmailTemplatesQuerySchema,
  patchEmailTemplateRequestSchema,
  previewEmailTemplateRequestSchema,
  previewEmailTemplateResponseSchema,
  testSendEmailTemplateRequestSchema,
  testSendEmailTemplateResponseSchema,
} from "@/schemas/email-automation.schema";
import {
  createEmailTemplate,
  deleteEmailTemplate,
  getEmailTemplate,
  listEmailTemplates,
  previewEmailTemplate,
  testSendEmailTemplate,
  updateEmailTemplate,
} from "@/services/email-templates.service";

import { emailAutomationCreator, emailAutomationScope } from "./context.js";

const listRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/{id}/email/templates",
    tags: ["Projects"],
    description:
      "List a project's reusable transactional and drip email templates, newest first.",
    request: {
      params: emailProjectParamsSchema,
      query: listEmailTemplatesQuerySchema,
    },
    responses: {
      200: jsonPaginatedSuccessResponse(
        z.array(emailTemplateSchema),
        "Email templates",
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
    path: "/{id}/email/templates",
    tags: ["Projects"],
    description:
      "Create a reusable transactional or drip email template supporting {{variable}} interpolation.",
    request: {
      params: emailProjectParamsSchema,
      body: {
        required: true,
        content: {
          "application/json": { schema: createEmailTemplateRequestSchema },
        },
      },
    },
    responses: {
      201: jsonSuccessResponse(emailTemplateSchema, "Email template created"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

const previewRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/{id}/email/templates/preview",
    tags: ["Projects"],
    description:
      "Render a saved or unsaved email template with sample {{variable}} values. Never sends email or modifies stored data.",
    request: {
      params: emailProjectParamsSchema,
      body: {
        required: true,
        content: {
          "application/json": { schema: previewEmailTemplateRequestSchema },
        },
      },
    },
    responses: {
      200: jsonSuccessResponse(
        previewEmailTemplateResponseSchema,
        "Rendered email template preview",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

const getRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/{id}/email/templates/{templateId}",
    tags: ["Projects"],
    description: "Get one email template by id.",
    request: { params: emailTemplateParamsSchema },
    responses: {
      200: jsonSuccessResponse(emailTemplateSchema, "Email template"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
    },
  }),
);

const patchRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "patch",
    path: "/{id}/email/templates/{templateId}",
    tags: ["Projects"],
    description:
      "Update an email template's copy, triggerEvent, blocks, or status.",
    request: {
      params: emailTemplateParamsSchema,
      body: {
        required: true,
        content: {
          "application/json": { schema: patchEmailTemplateRequestSchema },
        },
      },
    },
    responses: {
      200: jsonSuccessResponse(emailTemplateSchema, "Email template updated"),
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
    path: "/{id}/email/templates/{templateId}",
    tags: ["Projects"],
    description:
      "Delete an unused email template. Templates referenced by sequence steps or deliveries must be archived instead.",
    request: { params: emailTemplateParamsSchema },
    responses: {
      204: { description: "Email template deleted" },
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict"),
    },
  }),
);

const testSendRoute = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/{id}/email/templates/{templateId}/test-send",
    tags: ["Projects"],
    description:
      "Send a [TEST]-prefixed preview of an email template to up to 5 recipient addresses using the project's configured sender domain.",
    request: {
      params: emailTemplateParamsSchema,
      body: {
        required: true,
        content: {
          "application/json": { schema: testSendEmailTemplateRequestSchema },
        },
      },
    },
    responses: {
      200: jsonSuccessResponse(
        testSendEmailTemplateResponseSchema,
        "Test email sent",
      ),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      409: jsonErrorResponse("Conflict"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

export function mountEmailTemplateRoutes(
  app: Pick<OpenAPIHonoWithAuth, "openapi">,
): void {
  app.openapi(listRoute, async (c) => {
    const { id } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const result = await listEmailTemplates(scope, c.req.valid("query"));
    return ok(
      c,
      z.array(emailTemplateSchema).parse(result.templates),
      result.pagination,
    );
  });

  app.openapi(createRouteDef, async (c) => {
    const { id } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const createdTemplate = await createEmailTemplate(
      scope,
      c.req.valid("json"),
      emailAutomationCreator(c),
    );
    return created(c, emailTemplateSchema.parse(createdTemplate));
  });

  app.openapi(previewRoute, async (c) => {
    const { id } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const rendered = await previewEmailTemplate(scope, c.req.valid("json"));
    return ok(c, previewEmailTemplateResponseSchema.parse(rendered));
  });

  app.openapi(getRoute, async (c) => {
    const { id, templateId } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const template = await getEmailTemplate(scope, templateId);
    return ok(c, emailTemplateSchema.parse(template));
  });

  app.openapi(patchRoute, async (c) => {
    const { id, templateId } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const creator = emailAutomationCreator(c);
    const updated = await updateEmailTemplate(
      scope,
      templateId,
      c.req.valid("json"),
      creator.creatorUserId,
    );
    return ok(c, emailTemplateSchema.parse(updated));
  });

  app.openapi(deleteRoute, async (c) => {
    const { id, templateId } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    await deleteEmailTemplate(scope, templateId);
    return empty(c);
  });

  app.openapi(testSendRoute, async (c) => {
    const { id, templateId } = c.req.valid("param");
    const scope = await emailAutomationScope(c, id);
    const result = await testSendEmailTemplate(
      scope,
      templateId,
      c.req.valid("json"),
    );
    return ok(c, testSendEmailTemplateResponseSchema.parse(result));
  });
}
