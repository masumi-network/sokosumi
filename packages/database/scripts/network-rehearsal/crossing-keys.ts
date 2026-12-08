import {
  type CatalogObject,
  destination,
  type Reference,
  RehearsalError,
  tableDestination,
} from "./catalog.js";
import type { Check } from "./checks.js";

export type ReferentialAction =
  | "CASCADE"
  | "RESTRICT"
  | "SET NULL"
  | "NO ACTION"
  | "SET DEFAULT";

export interface CrossingKeySpec {
  direction: "network -> shared" | "shared -> mainnet";
  child: string;
  sourceColumns: readonly string[];
  parent: string;
  targetColumns: readonly string[];
  onDelete: ReferentialAction;
  onUpdate: ReferentialAction;
}

export const retiredLinkColumns = [
  { table: "taskEvent", column: "transactionId" },
  { table: "soko_bot_delegation", column: "jobId" },
] as const;

type Entry = readonly [
  child: string,
  columns: string | readonly string[],
  parent: string,
  onDelete: ReferentialAction,
  onUpdate?: ReferentialAction,
];

const networkToShared: readonly Entry[] = [
  ["Transaction", "userId", "user", "CASCADE"],
  ["credit_bucket", "userId", "user", "CASCADE"],
  ["UserAgentRating", "userId", "user", "CASCADE"],
  ["coworker_usage", "userId", "user", "CASCADE"],
  ["soko_bot_usage", "userId", "user", "CASCADE"],
  ["Job", "ownerId", "user", "SET NULL"],
  ["Job", "creatorUserId", "user", "SET NULL"],
  ["credit_bucket", "organizationId", "organization", "CASCADE"],
  ["Transaction", "organizationId", "organization", "SET NULL"],
  ["Transaction", "coworkerId", "coworker", "SET NULL"],
  ["Transaction", "workspaceId", "workspace", "SET NULL"],
  ["Transaction", "taskId", "task", "SET NULL"],
  ["Job", "organizationId", "organization", "SET NULL"],
  ["coworker_usage", "organizationId", "organization", "SET NULL"],
  ["soko_bot_usage", "organizationId", "organization", "SET NULL"],
  ["Job", "workspaceId", "workspace", "RESTRICT"],
  ["credit_bucket", "projectId", "project", "CASCADE"],
  ["Job", "projectId", "project", "SET NULL"],
  ["Job", "taskId", "task", "SET NULL"],
  ["task_x402_payment", "taskId", "task", "RESTRICT"],
  ["task_payment_claim", "taskEventId", "taskEvent", "SET NULL"],
  ["task_x402_payment", "taskEventId", "taskEvent", "SET NULL"],
  ["Job", "creatorSokoBotId", "soko_bot", "RESTRICT"],
  ["soko_bot_usage", "sokoBotId", "soko_bot", "CASCADE"],
  ["Job", "creatorCoworkerId", "coworker", "RESTRICT"],
  ["coworker_usage", "coworkerId", "coworker", "CASCADE"],
  [
    "task_event_charge",
    ["taskEventId", "network"],
    "taskEvent",
    "CASCADE",
    "NO ACTION",
  ],
  [
    "soko_bot_delegation_job",
    ["delegationId", "network"],
    "soko_bot_delegation",
    "CASCADE",
    "NO ACTION",
  ],
  ["soko_bot_schedule", "sokoBotId", "soko_bot", "CASCADE"],
  ["soko_bot_schedule", "workspaceId", "workspace", "CASCADE"],
  ["soko_bot_schedule", "taskId", "task", "CASCADE"],
  ["soko_bot_schedule", "requestedByUserId", "user", "SET NULL"],
  ["soko_bot_schedule_run", "turnId", "soko_bot_turn", "SET NULL"],
];

const sharedToMainnet: readonly Entry[] = [
  ["competitor_check", "transactionId", "Transaction", "SET NULL"],
  ["project_image_job", "transactionId", "Transaction", "SET NULL"],
  ["project_image_job", "refundTransactionId", "Transaction", "SET NULL"],
  ["seo_audit_chat_turn", "transactionId", "Transaction", "SET NULL"],
  ["jobShare", "jobId", "Job", "CASCADE"],
];

function toSpec(
  direction: CrossingKeySpec["direction"],
  [child, columns, parent, onDelete, onUpdate = "CASCADE"]: Entry,
): CrossingKeySpec {
  const sourceColumns = typeof columns === "string" ? [columns] : columns;
  return {
    direction,
    child,
    sourceColumns,
    parent,
    targetColumns: ["id", ...sourceColumns.slice(1)],
    onDelete,
    onUpdate,
  };
}

export const crossingKeyManifest: readonly CrossingKeySpec[] = [
  ...networkToShared.map((entry) => toSpec("network -> shared", entry)),
  ...sharedToMainnet.map((entry) => toSpec("shared -> mainnet", entry)),
];

interface KeyIdentity {
  childSchema: string;
  child: string;
  sourceColumns: readonly string[];
  parentSchema: string;
  parent: string;
}

interface ExpectedKey extends KeyIdentity {
  targetColumns: readonly string[];
  onDelete: ReferentialAction;
  onUpdate: ReferentialAction;
}

interface ObservedKey extends KeyIdentity {
  reference: Reference;
}

const keyId = (k: KeyIdentity) =>
  JSON.stringify([
    k.childSchema,
    k.child,
    k.sourceColumns,
    k.parentSchema,
    k.parent,
  ]);

const formatKey = (k: KeyIdentity) =>
  `${k.childSchema}.${k.child}(${k.sourceColumns.join(", ")}) -> ${k.parentSchema}.${k.parent}`;

function findRetiredColumns(catalog: CatalogObject[], schema: string) {
  return retiredLinkColumns
    .filter(({ table, column }) =>
      catalog.some(
        (row) =>
          row.kind === "column" &&
          row.schema === schema &&
          row.table === table &&
          row.name === column,
      ),
    )
    .map(({ table, column }) => `${schema}.${table}.${column}`);
}

function diffCrossingKeys(
  expectedList: readonly ExpectedKey[],
  observed: readonly ObservedKey[],
) {
  const expected = new Map(expectedList.map((entry) => [keyId(entry), entry]));
  const errors: string[] = [];
  for (const row of observed) {
    const id = keyId(row);
    const label = formatKey(row);
    const spec = expected.get(id);
    if (!spec) {
      errors.push(`Unexpected crossing foreign key ${label}.`);
      continue;
    }
    expected.delete(id);
    const { reference } = row;
    if (
      JSON.stringify(reference.columns) !== JSON.stringify(spec.targetColumns)
    ) {
      errors.push(
        `Crossing foreign key ${label} targetColumns differs: expected (${spec.targetColumns.join(", ")}), found (${reference.columns.join(", ")}).`,
      );
    }
    if (reference.onDelete !== spec.onDelete) {
      errors.push(
        `Crossing foreign key ${label} onDelete differs: expected ${spec.onDelete}, found ${reference.onDelete}.`,
      );
    }
    if (reference.onUpdate !== spec.onUpdate) {
      errors.push(
        `Crossing foreign key ${label} onUpdate differs: expected ${spec.onUpdate}, found ${reference.onUpdate}.`,
      );
    }
    if (reference.validated !== true) {
      errors.push(`Crossing foreign key ${label} is not validated.`);
    }
  }
  for (const spec of expected.values()) {
    errors.push(`Missing crossing foreign key ${formatKey(spec)}.`);
  }
  return errors;
}

function observedCrossingKeys(
  catalog: CatalogObject[],
  resolveSchemas: (
    row: CatalogObject,
    ref: Reference,
  ) => readonly [string, string],
) {
  const observed: ObservedKey[] = [];
  for (const row of catalog) {
    const reference = row.details.reference;
    if (row.kind !== "foreign key" || !reference) continue;
    const [childSchema, parentSchema] = resolveSchemas(row, reference);
    if (childSchema === parentSchema) continue;
    observed.push({
      childSchema,
      child: row.table,
      sourceColumns: reference.sourceColumns,
      parentSchema,
      parent: reference.table,
      reference,
    });
  }
  return observed;
}

export function assertSplitCrossingKeys(catalog: CatalogObject[]): void {
  const retired = findRetiredColumns(catalog, "shared");
  if (retired.length) {
    throw new RehearsalError(
      `Retired link column present: ${retired.join(", ")}.`,
    );
  }
  const expected: ExpectedKey[] = crossingKeyManifest.flatMap((spec) =>
    spec.direction === "network -> shared"
      ? [
          { ...spec, childSchema: "mainnet", parentSchema: "shared" },
          { ...spec, childSchema: "preprod", parentSchema: "shared" },
        ]
      : [{ ...spec, childSchema: "shared", parentSchema: "mainnet" }],
  );
  const errors = diffCrossingKeys(
    expected,
    observedCrossingKeys(catalog, (row, ref) => [row.schema, ref.schema]),
  );
  if (errors.length) throw new RehearsalError(errors.join(" "));
}

export function checkPublicCrossingKeys(
  before: CatalogObject[],
  callerKeys?: readonly (readonly [string, readonly string[], string])[],
): Check[] {
  const retired = findRetiredColumns(before, "public");
  const expected: ExpectedKey[] = crossingKeyManifest.map((spec) => ({
    ...spec,
    childSchema: spec.direction === "network -> shared" ? "mainnet" : "shared",
    parentSchema: spec.direction === "network -> shared" ? "shared" : "mainnet",
  }));
  const observed = observedCrossingKeys(before, (row, ref) => [
    destination(row),
    ref.schema === "public" ? tableDestination(ref.table) : ref.schema,
  ]);
  const errors = diffCrossingKeys(expected, observed);
  const checks: Check[] = [
    {
      name: "Retired link columns absent",
      pass: retired.length === 0,
      detail: retired.length
        ? `Retired link column present: ${retired.join(", ")}.`
        : "Expected zero. retired_link_columns = 0",
    },
    {
      name: "Crossing keys match the Ticket 54 manifest",
      pass: errors.length === 0,
      detail: errors.length
        ? errors.join(" ")
        : `${observed.length} catalogued links, ${expected.length} manifest links.`,
    },
  ];
  if (callerKeys) {
    const manifestTuples = crossingKeyManifest
      .map((spec) =>
        JSON.stringify([spec.child, spec.sourceColumns, spec.parent]),
      )
      .toSorted();
    const callerTuples = callerKeys
      .map((key) => JSON.stringify(key))
      .toSorted();
    checks.push({
      name: "Crossing keys match the reviewed Core inventory",
      pass: JSON.stringify(manifestTuples) === JSON.stringify(callerTuples),
      detail: `${callerTuples.length} reviewed links, ${manifestTuples.length} manifest links.`,
    });
  }
  return checks;
}
