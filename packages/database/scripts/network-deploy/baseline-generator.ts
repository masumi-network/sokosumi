import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Client } from "pg";
import {
  type CatalogObject,
  networkFunctions,
  objectKey,
  qualified,
  quote,
  readCatalog,
  userSchemas,
} from "../network-rehearsal/catalog.js";
import { linkNetworkCheck, linkTables } from "../network-rehearsal/checks.js";

const templateDirectory = new URL(
  "../../prisma/network-layout/network-trigger-bodies/",
  import.meta.url,
);
const deployConfig = `import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "./schema.prisma",
  migrations: { path: "./migrations" },
  datasource: { url: env("NETWORK_DEPLOY_TARGET") },
});
`;
const literal = (text: string) => "'" + text.replaceAll("'", "''") + "'";
const key = (row: CatalogObject) => objectKey({ ...row, schema: "" });

function linkCheck(row: CatalogObject) {
  return (
    row.kind === "constraint" &&
    linkTables.some(
      (table) => table === row.table && row.name === table + "_network_check",
    )
  );
}

export function compareNetworks(
  mainnet: CatalogObject[],
  preprod: CatalogObject[],
) {
  const others = new Map(preprod.map((row) => [key(row), row]));
  for (const row of mainnet) {
    const other = others.get(key(row));
    if (!other) throw Error(`Missing in Preprod: ${objectKey(row)}`);
    others.delete(key(row));
    if (linkCheck(row)) {
      if (
        row.definition === linkNetworkCheck("mainnet") &&
        other.definition === linkNetworkCheck("preprod")
      )
        continue;
    } else if (row.kind === "function" && networkFunctions.has(row.name)) {
      continue;
    } else if (
      row.definition === other.definition &&
      isDeepStrictEqual(sideDetails(row), sideDetails(other))
    ) {
      continue;
    }
    throw Error(`Network definitions differ: ${objectKey(row)}`);
  }
  for (const row of others.values())
    throw Error(`Missing in Mainnet: ${objectKey(row)}`);
}

function sideDetails({ schema, details }: CatalogObject) {
  const relative = (name: string) => (name === schema ? null : name);
  return {
    ...details,
    reference: details.reference && {
      ...details.reference,
      schema: relative(details.reference.schema),
    },
    ownedBy: details.ownedBy && {
      ...details.ownedBy,
      schema: relative(details.ownedBy.schema),
    },
  };
}

async function readSide(db: Client, schema: string, owner: string) {
  const rows = await readCatalog(db, [schema]);
  for (const row of rows) {
    const d = row.details;
    if (
      ((row.kind !== "index" || d.backedByConstraint) && d.options?.length) ||
      d.valid === false ||
      d.ready === false ||
      (d.accessMethod && d.accessMethod !== "heap") ||
      (d.constraintKind === "n" &&
        /\b(NOT VALID|NO INHERIT)$/.test(row.definition ?? "")) ||
      d.comment ||
      d.acl ||
      d.rowTypeAcl ||
      (d.owner && d.owner !== owner) ||
      d.rowSecurity ||
      d.forceRowSecurity ||
      (d.enabled && d.enabled !== "O") ||
      (d.persistence && d.persistence !== "p")
    )
      throw Error(`Unsupported attributes: ${objectKey(row)}`);
  }
  return rows;
}

function definition(row: CatalogObject) {
  if (!row.definition) throw Error(`Missing definition: ${objectKey(row)}`);
  return row.definition;
}

function emit(rows: CatalogObject[], functions?: string) {
  const network = functions !== undefined;
  const statements: string[] = [];
  const crossing: string[] = [];
  const kinds = new Set([
    "schema",
    "enum",
    "sequence",
    "table",
    "column",
    "function",
    "constraint",
    "index",
    "foreign key",
    "view",
    "trigger",
  ]);
  for (const row of rows) {
    if (!kinds.has(row.kind)) throw Error(`Unsupported ${objectKey(row)}`);
  }
  const of = (kind: string) => rows.filter((row) => row.kind === kind);
  for (const row of of("enum")) {
    if (!row.details.labels)
      throw Error(`Missing enum labels: ${objectKey(row)}`);
    statements.push(
      `CREATE TYPE ${quote(row.name)} AS ENUM (${row.details.labels.map(literal).join(", ")});`,
    );
  }
  for (const row of of("sequence")) {
    const [type, start, step, min, max, cache, cycle] =
      row.details.sequenceDefinition!;
    statements.push(
      `CREATE SEQUENCE ${quote(row.name)} AS ${type} START ${start} INCREMENT ${step} MINVALUE ${min} MAXVALUE ${max} CACHE ${cache} ${cycle === "true" ? "CYCLE" : "NO CYCLE"};`,
    );
  }
  const constraints = of("constraint");
  const columns = of("column").sort(
    (a, b) => a.details.attribute! - b.details.attribute!,
  );
  for (const table of of("table")) {
    const fields = columns
      .filter((col) => col.table === table.name)
      .map((col) => {
        const d = col.details;
        if (d.generated || d.identity)
          throw Error(`Unsupported column: ${objectKey(col)}`);
        const named = constraints.find(
          (c) =>
            c.table === col.table && c.details.constraintColumn === col.name,
        );
        return [
          quote(col.name),
          d.columnType,
          d.collation && `COLLATE ${d.collation}`,
          col.definition && `DEFAULT ${col.definition}`,
          named && `CONSTRAINT ${quote(named.name)}`,
          d.notNull && "NOT NULL",
        ]
          .filter(Boolean)
          .join(" ");
      });
    statements.push(
      `CREATE TABLE ${quote(table.name)} (\n  ${fields.join(",\n  ")}\n);`,
    );
  }
  if (network) {
    for (const row of of("function")) {
      if (!networkFunctions.has(row.name))
        throw Error(`Unsupported Network function: ${objectKey(row)}`);
    }
    statements.push(functions);
  } else {
    for (const row of of("function")) statements.push(definition(row) + ";");
  }
  statements.push("RESET check_function_bodies;");
  for (const row of constraints) {
    if (row.details.constraintKind === "n") continue;
    const add = `ALTER TABLE ${quote(row.table)} ADD CONSTRAINT ${quote(row.name)} `;
    if (network && linkCheck(row)) {
      statements.push(
        `DO $link$ BEGIN EXECUTE replace(${literal(add + linkNetworkCheck("@network@"))}, '@network@', current_schema()); END $link$;`,
      );
    } else statements.push(add + definition(row) + ";");
  }
  for (const row of of("index")) {
    if (!row.details.backedByConstraint) statements.push(definition(row) + ";");
  }
  for (const row of of("foreign key")) {
    const dest = row.details.reference!.schema;
    const isCrossing = !network && dest === "mainnet";
    if (dest !== row.schema && dest !== "shared" && !isCrossing)
      throw Error(`Unsupported foreign key: ${objectKey(row)}`);
    const table = isCrossing
      ? qualified(row.schema, row.table)
      : quote(row.table);
    (isCrossing ? crossing : statements).push(
      `ALTER TABLE ${table} ADD CONSTRAINT ${quote(row.name)} ${definition(row)};`,
    );
  }
  for (const row of of("view"))
    statements.push(`CREATE VIEW ${quote(row.name)} AS ${definition(row)};`);
  for (const row of of("trigger")) statements.push(definition(row) + ";");
  for (const row of of("sequence")) {
    const owner = row.details.ownedBy;
    if (owner)
      statements.push(
        `ALTER SEQUENCE ${quote(row.name)} OWNED BY ${quote(owner.table)}.${quote(owner.column)};`,
      );
  }
  return { statements, crossing };
}

async function networkTemplate(directory: URL) {
  const text = (
    await Promise.all(
      ["2-write-rules.sql", "3-history.sql"].map((name) =>
        readFile(new URL(name, directory), "utf8"),
      ),
    )
  ).join("\n");
  const tag = "$network_template$";
  const outer = "$network_bodies$";
  if (text.includes(tag) || text.includes(outer))
    throw Error("Network template contains its dollar tag");
  return `DO ${outer} BEGIN EXECUTE replace(${tag}${text}${tag}, '@network@', current_schema()); END ${outer};`;
}

export async function generateBaselines(
  db: Client,
  outDir: string,
  migrationName: string,
  templates = templateDirectory,
) {
  if (
    !migrationName ||
    migrationName !== basename(migrationName) ||
    migrationName.startsWith(".")
  )
    throw Error("Invalid migration name");
  if (db.getTransactionStatus() !== "I")
    throw Error("Expected an idle reference connection");
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  let histories: Record<string, string[]>;
  try {
    if (
      !isDeepStrictEqual(await userSchemas(db), [
        "mainnet",
        "preprod",
        "public",
        "shared",
      ])
    )
      throw Error("Expected the split reference schemas");
    const {
      rows: [role],
    } = await db.query<{ owner: string }>(
      "SELECT pg_catalog.md5(current_user::text) AS owner",
    );
    const shared = emit(await readSide(db, "shared", role.owner));
    const mainnet = await readSide(db, "mainnet", role.owner);
    compareNetworks(mainnet, await readSide(db, "preprod", role.owner));
    const network = emit(mainnet, await networkTemplate(templates));
    const publicRows = await readCatalog(db, ["public"]);
    const extensionRelations = new Set(
      publicRows.filter((row) => row.details.extension).map((row) => row.name),
    );
    for (const row of publicRows) {
      if (
        row.kind === "schema" ||
        row.kind === "schema comment" ||
        row.kind === "extension" ||
        row.details.extension ||
        extensionRelations.has(row.table) ||
        (row.kind === "table" && row.name === "_prisma_migrations") ||
        row.table === "_prisma_migrations"
      )
        continue;
      throw Error(`Unsupported public object: ${objectKey(row)}`);
    }
    histories = {
      shared: [
        ...publicRows
          .filter((row) => row.kind === "extension")
          .map(
            ({ name }) => `CREATE EXTENSION ${quote(name)} WITH SCHEMA public;`,
          ),
        "SET check_function_bodies = off;",
        ...shared.statements,
      ],
      network: [
        "DO $guard$ BEGIN IF current_schema() NOT IN ('mainnet', 'preprod') OR current_schema() IS NULL THEN RAISE EXCEPTION 'expected a Network schema'; END IF; END $guard$;",
        "SET check_function_bodies = off;",
        ...network.statements,
        `DO $cross$ BEGIN IF current_schema() = 'mainnet' THEN\n${shared.crossing.join("\n")}\nEND IF; END $cross$;`,
      ],
    };
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
  try {
    await mkdir(outDir);
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code !== "EEXIST" ||
      !(await lstat(outDir)).isDirectory()
    )
      throw error;
  }
  if ((await readdir(outDir)).length)
    throw Error("Expected an empty output directory");
  const created: string[] = [];
  try {
    for (const [side, sql] of Object.entries(histories)) {
      const dir = join(outDir, side);
      await mkdir(dir);
      created.push(dir);
      const migration = join(dir, "migrations", migrationName);
      await mkdir(migration, { recursive: true });
      await writeFile(
        join(migration, "migration.sql"),
        sql.join("\n\n") + "\n",
      );
      await writeFile(
        join(dir, "migrations", "migration_lock.toml"),
        'provider = "postgresql"\n',
      );
      await writeFile(
        join(dir, "schema.prisma"),
        'datasource db {\n  provider = "postgresql"\n}\n',
      );
      await writeFile(join(dir, "prisma.config.ts"), deployConfig);
    }
  } catch (error) {
    for (const dir of created) await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
