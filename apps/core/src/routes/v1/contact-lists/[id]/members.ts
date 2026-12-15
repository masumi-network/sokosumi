import { createRoute, z } from "@hono/zod-openapi";
import { contactListMembersSchema } from "@sokosumi/utils";
import { jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { contactListSchema } from "@/schemas/contact.schema";
import { updateContactListMembers } from "@/services/contact-lists.service";
import { inContactTransaction } from "@/services/contacts.service";
import { contactActor } from "../../contacts/context";
import { contactListErrors } from "../errors";

const idParams = z.object({ id: z.uuid() });

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "post",
    path: "/{id}/members",
    tags: ["Contact lists"],
    description:
      "Add and remove contacts on a manual list in one call. Adding a member twice is a no-op. Smart lists answer 422.",
    request: {
      params: idParams,
      body: {
        content: { "application/json": { schema: contactListMembersSchema } },
      },
    },
    responses: {
      200: jsonSuccessResponse(contactListSchema, "List"),
      ...contactListErrors,
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const actor = await contactActor(c);
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    return ok(
      c,
      contactListSchema.parse(
        await inContactTransaction((tx) =>
          updateContactListMembers(tx, actor, id, body),
        ),
      ),
    );
  });
}
