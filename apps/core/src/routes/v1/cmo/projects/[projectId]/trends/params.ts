import { z } from "@hono/zod-openapi";

import { cmoProjectParamsSchema } from "@/schemas/cmo.schema";

export const cmoTrendSourceParamsSchema = cmoProjectParamsSchema.extend({
  sourceId: z
    .string()
    .uuid()
    .openapi({ param: { name: "sourceId", in: "path" } }),
});

export const cmoTrendPostParamsSchema = cmoProjectParamsSchema.extend({
  postId: z
    .string()
    .uuid()
    .openapi({ param: { name: "postId", in: "path" } }),
});
