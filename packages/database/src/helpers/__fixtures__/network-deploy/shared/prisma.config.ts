// Test fixture. `migrate-deploy-network.ts` puts the step's direct URL, with
// its `schema`, in the child's DATABASE_URL_UNPOOLED; nothing else is read.
import type { PrismaConfig } from "prisma/config";

export default {
  schema: "schema.prisma",
  migrations: { path: "migrations" },
  datasource: {
    url: process.env.DATABASE_URL_UNPOOLED ?? "",
  },
} satisfies PrismaConfig;
