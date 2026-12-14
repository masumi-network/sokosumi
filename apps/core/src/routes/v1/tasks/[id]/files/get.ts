import { createRoute } from "@hono/zod-openapi";

import { requireTaskReadForRouteVars } from "@/helpers/access-control";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import { mapTaskFile } from "@/helpers/task";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { taskFilesSchema } from "@/schemas/task-file.schema";
import { taskFileApiInclude } from "@/types/task";
import { taskParamsSchema } from "../../params";

const route = createRoute({
  method: "get",
  path: "/{id}/files",
  description: "List files uploaded to a task (newest first)",
  tags: ["Tasks"],
  request: {
    params: taskParamsSchema,
  },
  responses: {
    200: jsonSuccessResponse(taskFilesSchema, "Task files"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id: taskId } = c.req.valid("param");

    await requireTaskReadForRouteVars(c.var, taskId);
    const files = await prisma.taskFile.findMany({
      where: { taskId },
      include: taskFileApiInclude,
      orderBy: { createdAt: "desc" },
    });

    return ok(
      c,
      taskFilesSchema.parse(
        files.map((file) =>
          mapTaskFile({
            ...file,
            taskId,
          }),
        ),
      ),
    );
  });
}
