import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import {
  deriveClientSchemas,
  loadSchemaSources,
  scanSchema,
} from "../derive-client-schemas.js";
import { renderCandidateInput } from "../generate-client-candidates.js";
import { packageRoot, targetVariable } from "./artifact.js";

type Side = "shared" | "network";
const prisma = join(packageRoot, "node_modules/.bin/prisma");
const history = (side: Side) => join(packageRoot, "network-migrations", side);

export function localAdmin(input = "") {
  if (!URL.canParse(input))
    throw Error(
      "Set MIGRATION_DATABASE_URL to a local PostgreSQL /postgres URL",
    );
  const url = new URL(input);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1"].includes(url.hostname) ||
    !url.username ||
    url.pathname !== "/postgres" ||
    url.search ||
    url.hash
  )
    throw Error(
      "MIGRATION_DATABASE_URL must specify a user and local /postgres without options",
    );
  url.hostname = "127.0.0.1";
  url.port ||= "5432";
  return url;
}

function options(url: URL, schema: string) {
  const target = new URL(url);
  target.searchParams.set("schema", schema);
  return {
    cwd: packageRoot,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      USER: process.env.USER,
      [targetVariable]: target.href,
    },
  };
}

function replay(url: URL, side: Side) {
  for (const schema of side === "shared"
    ? ["shared"]
    : ["shared", "mainnet", "preprod"]) {
    const config = join(
      history(schema === "shared" ? "shared" : "network"),
      "prisma.config.ts",
    );
    execFileSync(prisma, ["migrate", "deploy", "--config", config], {
      ...options(url, schema),
      stdio: "inherit",
    });
  }
}

function migrationSchema(side: Side) {
  const sources = loadSchemaSources(join(packageRoot, "prisma"));
  const placement = JSON.parse(
    readFileSync(join(packageRoot, "prisma/network-tables.json"), "utf8"),
  );
  let subset = deriveClientSchemas(sources, placement)[side];
  // The client still needs these selectors. The switch replaced the physical
  // indexes with network-aware and untagged keys, both present in the subset.
  if (side === "shared") {
    const selectors = new Map([
      ["History", "@@unique([kind,entityId])"],
      [
        "Notification",
        "@@unique([userId,kind,referenceId,eventId,messageKey])",
      ],
    ]);
    for (const model of scanSchema({
      path: "shared.prisma",
      content: subset,
    }).reverse()) {
      const selector = selectors.get(model.name);
      if (!selector) continue;
      const key = model.members.find(
        (member) => member.text.replaceAll(/\s/g, "") === selector,
      );
      if (key) subset = subset.slice(0, key.start) + subset.slice(key.end);
    }
  }
  return renderCandidateInput(sources, subset, "./unused");
}

async function diff(url: URL, side: Side, schema: string, file: string) {
  // Single-schema introspection rejects outgoing cross-schema FKs (P4002).
  // Remove only those from the disposable replay, never from a dev database.
  const db = new Client({ connectionString: url.href });
  await db.connect();
  try {
    const { rows } = await db.query<{ sql: string }>(
      `
      SELECT format('ALTER TABLE %s DROP CONSTRAINT %I', c.conrelid::regclass, c.conname) AS sql
      FROM pg_constraint c JOIN pg_class target ON target.oid=c.confrelid
      WHERE c.contype='f' AND c.connamespace=$1::regnamespace
        AND target.relnamespace <> c.connamespace`,
      [schema],
    );
    for (const { sql } of rows) await db.query(sql);
  } finally {
    await db.end();
  }
  const result = spawnSync(
    prisma,
    [
      "migrate",
      "diff",
      "--config",
      join(history(side), "prisma.config.ts"),
      "--from-config-datasource",
      "--to-schema",
      file,
      "--script",
      "--exit-code",
    ],
    {
      ...options(url, schema),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  if (result.status === 0) return "";
  if (result.status !== 2 || !result.stdout) throw Error("Prisma diff failed");
  return result.stdout;
}

const networkTemplate = `DO $network_bodies$ BEGIN EXECUTE replace($network_template$
-- Put trigger functions and triggers here. Use @network@. for identifiers and '@network@' for values.
$network_template$, '@network@', current_schema()); END $network_bodies$;
`;

async function main([command, side, flag, name, ...extra]: string[]) {
  if (
    (side !== "shared" && side !== "network") ||
    extra.length ||
    !(
      (command === "dev" &&
        (flag === undefined ||
          (flag === "--name" && name && /^[a-z0-9_]+$/.test(name)))) ||
      (command === "reset" && flag === "--force" && name === undefined) ||
      (command === "check-drift" && flag === undefined)
    )
  )
    throw Error(
      "Expected dev <shared|network> [--name snake_case], reset <shared|network> --force or check-drift <shared|network>",
    );
  // pg reads PGPORT, PGOPTIONS and other defaults from the caller.
  for (const key of Object.keys(process.env))
    if (key.startsWith("PG")) delete process.env[key];
  const base = localAdmin(process.env.MIGRATION_DATABASE_URL);
  const admin = new Client({ connectionString: base.href });
  await admin.connect();
  try {
    if (command === "check-drift" || name) {
      const shadow = `shadow_${side}_${randomUUID().replaceAll("-", "")}`;
      await admin.query(`CREATE DATABASE ${shadow} TEMPLATE template0`);
      try {
        const url = new URL(shadow, base);
        replay(url, side);
        using work = mkdtempDisposableSync(join(tmpdir(), "migration-"));
        const file = join(work.path, "schema.prisma");
        writeFileSync(file, migrationSchema(side));

        const sql = await diff(
          url,
          side,
          side === "shared" ? "shared" : "mainnet",
          file,
        );
        if (
          side === "network" &&
          sql !== (await diff(url, side, "preprod", file))
        )
          throw Error("Mainnet and Preprod produce different migration SQL");
        if (!name) {
          console.info(sql || "No drift.");
          return sql ? 2 : 0;
        }
        const stamp = new Date()
          .toISOString()
          .replaceAll(/\D/g, "")
          .slice(0, 14);
        const dir = join(history(side), "migrations", stamp + "_" + name);
        mkdirSync(dir);
        writeFileSync(
          join(dir, "migration.sql"),
          sql ||
            (side === "network"
              ? networkTemplate
              : "-- Add custom SQL here.\n"),
        );
        console.info("Created for review:", dir);
        if (/\b(?:vector|gin_trgm_ops|unaccent)\b/i.test(sql))
          console.warn(
            "Qualify extension objects with public. before applying this migration. See docs/agents/migrations.md.",
          );
        return 0;
      } finally {
        await admin.query(`DROP DATABASE ${shadow}`);
      }
    }

    const dev = `sokosumi_dev_${side}`;
    const { rows } = await admin.query(
      "SELECT shobj_description(oid,'pg_database') AS marker FROM pg_database WHERE datname=$1",
      [dev],
    );
    if (rows.length && rows[0].marker !== "sokosumi local migrations")
      throw Error(`Refusing unmanaged database ${dev}`);
    if (command === "reset" && rows.length)
      await admin.query(`DROP DATABASE ${dev}`);
    if (command === "reset" || !rows.length) {
      await admin.query(`CREATE DATABASE ${dev} TEMPLATE template0`);
      await admin.query(
        `COMMENT ON DATABASE ${dev} IS 'sokosumi local migrations'`,
      );
    }
    replay(new URL(dev, base), side);
    return 0;
  } finally {
    await admin.end();
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
