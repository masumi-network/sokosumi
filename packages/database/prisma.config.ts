import "dotenv/config";

import type { PrismaConfig } from "prisma/config";

import {
  checkMigrateDeployEnv,
  isDbMutatingPrismaCommand,
} from "./src/helpers/migrate-deploy-preflight.js";

// Preflight only DB-mutating CLI commands (`migrate …`, `db …`): Preview
// without DATABASE_URL_UNPOOLED fails closed so a raw `prisma migrate deploy`
// cannot fall back to a shared/production DATABASE_URL. No-DB commands like
// `prisma generate` skip it: they have nothing to guard and must not fail
// turbo, Core vercel-build, or a direct `pnpm prisma:generate`.
const preflight = isDbMutatingPrismaCommand(process.argv)
  ? checkMigrateDeployEnv({
      VERCEL: process.env.VERCEL,
      VERCEL_ENV: process.env.VERCEL_ENV,
      DATABASE_URL: process.env.DATABASE_URL,
      DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    })
  : { ok: true as const, messages: [] };

for (const message of preflight.messages) {
  const prefix =
    message.level === "error" ? "[prisma] error:" : "[prisma] warning:";
  const write = message.level === "error" ? console.error : console.warn;
  write(`${prefix} ${message.text}`);
}

if (!preflight.ok) {
  throw new Error(
    preflight.messages.map((message) => message.text).join("\n") ||
      "Prisma config preflight failed",
  );
}

// The legacy history is gone: refuse before connecting, as the closed package scripts do.
const closed = process.argv.includes("migrate")
  ? ["dev", "deploy", "reset"].find((command) => process.argv.includes(command))
  : undefined;
if (closed) {
  const text = `prisma migrate ${closed} is closed after the Network switch until the new migration workflow lands; see packages/database/AGENTS.md.`;
  console.error(`[prisma] error: ${text}`);
  throw new Error(text);
}

export default {
  schema: "prisma",
  datasource: {
    // Prefer non-pooler URL for migrate deploy (Neon DDL via PgBouncer fails).
    // Vercel Neon integration injects DATABASE_URL_UNPOOLED automatically
    // (Production + per-preview branches). Fall back to DATABASE_URL for
    // local/dev. Placeholder only for prisma generate.
    url:
      process.env.DATABASE_URL_UNPOOLED ||
      process.env.DATABASE_URL ||
      "postgresql://user:password@localhost:5432/sokosumi?schema=public",
  },
} satisfies PrismaConfig;
