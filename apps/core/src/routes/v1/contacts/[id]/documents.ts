import { createRoute, z } from "@hono/zod-openapi";
import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { resolveFileActor } from "@/lib/files/actor";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { requireWorkspaceContext } from "@/middleware/workspace";
import { contactDocumentSchema } from "@/schemas/contact.schema";
import {
  CONTACT_DOCUMENTS_LIMIT,
  listContactDocuments,
} from "@/services/contact-documents.service";
import { contactActor } from "../context";

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/{id}/documents",
    tags: ["Contacts"],
    description: [
      `Documents in Files that tag this contact with an @ mention (the link \`[@Name](/contacts?contact={id})\`; a bare URL does not count), newest edit first, at most ${CONTACT_DOCUMENTS_LIMIT}.`,
      "Lists only files the caller may open. A save shows here once Files has read it, usually within a minute.",
    ].join("\n"),
    request: { params: z.object({ id: z.uuid() }) },
    responses: {
      200: jsonSuccessResponse(z.array(contactDocumentSchema), "Documents"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Contact not found"),
      422: jsonErrorResponse("Invalid id"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const actor = await contactActor(c);
    const workspace = requireWorkspaceContext(c.var.workspaceContext);
    const userContext = await requireAuthorizedUserContext(c.var.authContext);
    const documents = await listContactDocuments({
      workspaceId: actor.workspaceId,
      actor: resolveFileActor(userContext, {
        organizationId: workspace.organizationId,
      }),
      contactId: c.req.valid("param").id,
    });
    return ok(c, z.array(contactDocumentSchema).parse(documents));
  });
}
