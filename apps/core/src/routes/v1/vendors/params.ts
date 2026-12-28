import { z } from "@hono/zod-openapi";

export const vendorCoworkerParamsSchema = z.object({
  id: z.string().openapi({
    param: { name: "id", in: "path" },
    description: "Vendor ID",
    example: "01960001-0001-7001-8001-000000000001",
  }),
  coworkerId: z.string().openapi({
    param: { name: "coworkerId", in: "path" },
    description: "Coworker ID",
    example: "cow_123",
  }),
});

export const vendorInviteParamsSchema = z.object({
  inviteId: z.string().openapi({
    param: { name: "inviteId", in: "path" },
    description: "Vendor member invitation ID",
    example: "01960001-0001-7001-8001-000000000009",
  }),
});

export const vendorMemberParamsSchema = z.object({
  id: z.string().openapi({
    param: { name: "id", in: "path" },
    description: "Vendor ID",
    example: "01960001-0001-7001-8001-000000000001",
  }),
  userId: z.string().openapi({
    param: { name: "userId", in: "path" },
    description: "Member user ID",
    example: "user_123",
  }),
});

export const vendorParamsSchema = z.object({
  id: z.string().openapi({
    param: { name: "id", in: "path" },
    description: "Vendor ID",
    example: "01960001-0001-7001-8001-000000000001",
  }),
});
