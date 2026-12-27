import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  draftConsent,
  draftRead,
  draftReceipt,
  draftResult,
} from "@/schemas/seo-draft.schema";
import { consentToDrafts, readDrafts } from "@/services/seo-draft.service";

const params = z.object({ id: z.string().min(1).max(128) });
const errors = {
  400: jsonErrorResponse("Bad Request"),
  401: jsonErrorResponse("Unauthorized"),
  403: jsonErrorResponse("Forbidden"),
  404: jsonErrorResponse("Not Found"),
  409: jsonErrorResponse("Conflict"),
  422: jsonErrorResponse("Invalid evidence"),
  503: jsonErrorResponse("Storage unavailable"),
};
const consent = createRoute({
  method: "post",
  path: "/{id}/seo-drafts/consent-v1",
  tags: ["Tasks"],
  description:
    "Approve or withdraw first-hand publication claims for this Task and exact page. The owner approves the SHA-256 of a file in their private Sokosumi data room and its use in the Task report.",
  request: {
    params,
    body: {
      required: true,
      content: { "application/json": { schema: draftConsent } },
    },
  },
  responses: {
    200: jsonSuccessResponse(draftReceipt, "Task draft consent"),
    ...errors,
  },
});
const read = createRoute({
  method: "post",
  path: "/{id}/seo-drafts/context-v1",
  tags: ["Tasks"],
  description:
    "Read only eligible publication claims for the assigned running SEO Task. Repeat before each writer call and delivery.",
  request: {
    params,
    body: {
      required: true,
      content: { "application/json": { schema: draftRead } },
    },
  },
  responses: {
    200: jsonSuccessResponse(draftResult, "Approved first-hand claims"),
    ...errors,
  },
});
export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(consent, async (c) => {
    c.header("Cache-Control", "no-store");
    return ok(
      c,
      await consentToDrafts(
        c.var.authContext,
        c.req.valid("param").id,
        c.req.valid("json"),
      ),
    );
  });
  app.openapi(read, async (c) => {
    c.header("Cache-Control", "no-store");
    return ok(
      c,
      await readDrafts(
        c.var.authContext,
        c.req.valid("param").id,
        c.req.valid("json"),
        c.req.header("X-SEO-Draft-Publication") === "1",
      ),
    );
  });
}
