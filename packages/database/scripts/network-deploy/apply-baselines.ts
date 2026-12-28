import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { Client } from "pg";
import { seedBaselineReferences } from "../baseline-reference/seed.js";
import { createCanonicalSchemas } from "../network-rehearsal/record.js";
import { packageRoot, targetVariable } from "./artifact.js";

const config = (side: string) =>
  join(packageRoot, "network-migrations", side, "prisma.config.ts");
const literalNames = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};

/** Applies the shared baseline on shared, then the network baseline on mainnet and on preprod. */
export function applyBaselines(
  target: URL,
  deploy: (args: string[], url: URL) => void,
  configs = { shared: config("shared"), network: config("network") },
) {
  for (const [schema, path] of [
    ["shared", configs.shared],
    ["mainnet", configs.network],
    ["preprod", configs.network],
  ]) {
    const url = new URL(target);
    url.searchParams.set("schema", schema);
    deploy(["exec", "prisma", "migrate", "deploy", "--config", path], url);
  }
}

/** Builds an empty database from the two baselines and seeds the references, like a bootstrap deploy. */
async function main(input: string | undefined, env = process.env) {
  if (Object.entries(literalNames).some(([key, name]) => env[key] !== name)) {
    console.error(
      "apply-baselines refused: DATABASE_SCHEMA_SHARED, DATABASE_SCHEMA_MAINNET and DATABASE_SCHEMA_PREPROD must be shared, mainnet and preprod.",
    );
    return 2;
  }
  if (!input || !URL.canParse(input)) {
    console.error("usage: apply-baselines.ts <postgresql url>");
    return 2;
  }
  const target = new URL(input);
  const db = new Client({ connectionString: target.href });
  await db.connect();
  try {
    // Only an empty database is accepted: a placed, legacy-migrated or already built one is refused before any write.
    const { rows } = await db.query(
      "SELECT to_regclass('public.sokosumi_network_placement') IS NOT NULL OR to_regclass('public._prisma_migrations') IS NOT NULL OR EXISTS (SELECT FROM pg_catalog.pg_namespace WHERE nspname IN ('shared', 'mainnet', 'preprod')) AS held",
    );
    if (rows[0].held) {
      console.error(
        "apply-baselines refused: the database is not empty. Use a new, empty database. For an agent database run pnpm db:down --force, then pnpm db:up.",
      );
      return 2;
    }
    // Owned and granted like a bootstrap deploy's schemas, not by the connecting role.
    await createCanonicalSchemas(db);
    applyBaselines(target, (args, url) => {
      const child = spawnSync("pnpm", args, {
        cwd: packageRoot,
        stdio: "inherit",
        env: { ...env, [targetVariable]: url.href },
      });
      if (child.status !== 0)
        throw new Error(
          `prisma migrate deploy failed on ${url.searchParams.get("schema")}`,
        );
    });
    await seedBaselineReferences({
      kind: "fresh",
      sharedTransaction: async (write) => {
        await db.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        try {
          await write(db);
          await db.query("COMMIT");
        } catch (error) {
          await db.query("ROLLBACK");
          throw error;
        }
      },
    });
    return 0;
  } finally {
    await db.end();
  }
}

if (import.meta.main) process.exitCode = await main(process.argv[2]);
