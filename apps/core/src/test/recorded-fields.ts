const statements = ["statements"];
const catalog = ["count", "outside", "transactions"];
const chat = ["statements", "digest"];
const sql = ["sql"];
const spend = [
  "statements",
  "flows",
  "order",
  "raw.boundTimes",
  "raw.statementDigests",
  "sendOrder",
  "sentBeforeAnswered",
];

export const readerSqlPaths = {
  agentPreview: ["agentPreview", "queries"],
  balance: ["balanceQueries"],
  history: ["historyQueries"],
  alert: ["publicAlert", "statements"],
} as const;

// These are the on-disk fields, before historical comparison adapters run.
// Paths are relative to one case in both the assertion and the recorder.
const fixtureFields: Record<string, readonly string[]> = {
  "agent-catalog": [
    "count",
    "transactions",
    "outsideTransactions",
    "outsideValues",
  ],
  "admin-catalog-mainnet": catalog,
  "catalog-mainnet": catalog,
  "reviews-categories-schema-mainnet": catalog,
  "claims-mainnet": ["sql", "fanOut"],
  "coworker-payment-network": ["statements", "*.statements"],
  "current-funding": statements,
  "billing-mainnet-only": statements,
  "job-hire-network": statements,
  "post-spend": statements,
  "chat-result-network": chat,
  "chat-result-credentials": chat,
  hire: ["lookup", "statements"],
  "jobs-mainnet": ["observed.sql", "cursorWrites"],
  reads: ["count", "ordered", "parallel", "writeSkeleton"],
  "reads-original-task": ["digest"],
  reports: ["log"],
  writes: [
    "statementCount",
    "statementsOrdered",
    "txBoundaries",
    "writeSkeleton",
  ],
  "mainnet-only-feature": [
    "statementCount",
    "statementPrefixes",
    "concurrentReads",
  ],
  "purge-mainnet": sql,
  "turns-mainnet": sql,
  "source-import": sql,
  "agent-sync-readiness": ["sequence"],
  "agent-sync-registry": ["transactions", "queries"],
  "task-credits-spend": [
    "statements",
    "paused.statements",
    "woken.statements",
    "charged.statements",
    "failed.statements",
    "again.statements",
    "first.statements",
    "replay.statements",
  ],
  "soko-bot-network-reads": [],
};

export function sqlFieldsFor(fixture: string): readonly string[] {
  return fixtureFields[fixture] ?? spend;
}

export function fieldsInEachCase(fixture: string): string[] {
  return sqlFieldsFor(fixture).map((field) => `*.${field}`);
}

/** Paths are declared by each fixture adapter; no field name is implicitly discarded. */
export function withoutRecordedFields(
  value: unknown,
  paths: readonly string[],
): unknown {
  function visit(item: unknown, remaining: readonly string[][]): unknown {
    if (item === null || typeof item !== "object" || item instanceof Date)
      return item;
    if (Array.isArray(item))
      return item.map((row, i) =>
        visit(
          row,
          remaining
            .filter(([key]) => key === "*" || key === String(i))
            .map((path) => path.slice(1)),
        ),
      );
    return Object.fromEntries(
      Object.entries(item).flatMap(([key, child]) => {
        const matching = remaining
          .filter(([head]) => head === key || head === "*")
          .map((path) => path.slice(1));
        return matching.some((path) => path.length === 0)
          ? []
          : [[key, visit(child, matching)]];
      }),
    );
  }
  return visit(
    value,
    paths.map((path) => path.split(".")),
  );
}

/** SQL bindings may introduce an ID before it appears in the business results. */
export function renumberRecordedIds(value: unknown): unknown {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([key, item]) => [key, sorted(item)]),
          )
        : value;
  const ids = new Map<string, string>();
  return JSON.parse(
    JSON.stringify(sorted(value)).replace(/<id \d+>/g, (id) => {
      if (!ids.has(id)) ids.set(id, `<id ${ids.size + 1}>`);
      return ids.get(id) ?? id;
    }),
  );
}
