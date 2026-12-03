import { createRoute, z } from "@hono/zod-openapi";

import { archiveAdminCmoWaitlistEntry } from "@/helpers/cmo-waitlist";
import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";

const route = createRoute({
  method: "delete",
  path: "/{id}",
  operationId: "deleteAdminCmoWaitlistEntry",
  description: "Archive a CMO.XYZ waitlist entry (admin only).",
  tags: ["Admin"],
  request: {
    params: z.object({ id: z.uuid() }),
  },
  responses: {
    204: { description: "Archived" },
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id } = c.req.valid("param");
    await archiveAdminCmoWaitlistEntry(id);
    return empty(c);
  });
}
