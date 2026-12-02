import { z } from "@hono/zod-openapi";

export const eventParamsSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(512)
    .openapi({
      param: { name: "id", in: "path" },
      description:
        "The provider's event id, as `eventId` on the Calendar entry",
    }),
});

export const eventConnectionQuerySchema = z.object({
  connectionId: z
    .uuid()
    .openapi({ description: "The caller's connection the event lives in" }),
});
