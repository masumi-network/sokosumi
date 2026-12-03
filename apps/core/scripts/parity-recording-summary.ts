import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  renumberRecordedIds,
  withoutRecordedFields,
} from "../src/test/recorded-fields";

type Row = Record<string, unknown>;

// These are the on-disk fields, before historical comparison adapters run.
const sqlFields: Record<string, string[]> = {
  "agent-catalog": [
    "count",
    "transactions",
    "outsideTransactions",
    "outsideValues",
  ],
  "claims-mainnet": ["sql", "fanOut"],
  "coworker-payment-network": ["*.statements"],
  "grant-plans": ["statements", "sendOrder", "sentBeforeAnswered", "flows"],
  "grant-polar": [
    "statements",
    "sendOrder",
    "sentBeforeAnswered",
    "flows",
    "raw.boundTimes",
  ],
  "grant-stripe": ["statements", "order", "flows", "raw.statementDigests"],
  grant: ["statements", "sendOrder", "sentBeforeAnswered"],
  hire: ["lookup", "statements"],
  "jobs-mainnet": ["observed.sql", "cursorWrites"],
  reads: ["count", "ordered", "parallel", "writeSkeleton"],
  reports: ["log"],
  writes: [
    "statementCount",
    "statementsOrdered",
    "txBoundaries",
    "writeSkeleton",
  ],
  "chat-result-network": ["statements", "digest"],
  "chat-result-credentials": [],
  "task-credits-spend": ["statements", "*.statements"],
};

function cases(file: string, value: Row) {
  const result = new Map<string, { raw: unknown; business: unknown }>();
  function add(name: string, raw: unknown, fields: string[]) {
    result.set(name, {
      raw,
      business: renumberRecordedIds(withoutRecordedFields(raw, fields)),
    });
  }
  if (file.endsWith(".http.json")) {
    add("HTTP requests", value, []);
  } else if (file === "reads-original-task") {
    add("original Task Job include", value, ["digest"]);
  } else if (file === "readers") {
    for (const [key, row] of Object.entries(value)) {
      if (key === "balanceQueries" || key === "historyQueries")
        result.set(key, { raw: row, business: null });
      else
        add(
          key,
          row,
          key === "agentPreview"
            ? ["queries"]
            : key === "publicAlert"
              ? ["statements"]
              : [],
        );
    }
  } else if (file.startsWith("base-") || file === "purge-mainnet") {
    add(file, value, ["sql"]);
  } else if (file === "mainnet-only-feature") {
    const families = value.originMainStatementsByFamily as Row;
    for (const [name, row] of Object.entries(
      value.expectedStatusAndProviders as Record<string, Row>,
    ))
      add(name, { ...row, prefixes: families[name] }, [
        "statementCount",
        "prefixes",
        "concurrentReads",
      ]);
  } else if (
    value.calls &&
    Array.isArray(value.results) &&
    Array.isArray(value.sql)
  ) {
    const dictionary = value.sql;
    const expand = ([index, ...bindings]: [number, ...unknown[]]) => [
      dictionary[index],
      ...bindings,
    ];
    for (const [name, index] of Object.entries(
      value.calls as Record<string, number>,
    )) {
      const row = value.results[index];
      add(
        name,
        {
          ...row,
          outside: row.outside.map(expand),
          transactions: row.transactions.map((tx: [number, ...unknown[]][]) =>
            tx.map(expand),
          ),
        },
        ["count", "outside", "transactions"],
      );
    }
  } else if (Array.isArray(value.ticks) && Array.isArray(value.sql)) {
    const dictionary = value.sql;
    for (const tick of value.ticks)
      add(
        tick.phase,
        { ...tick, sequence: tick.sequence.map((i: number) => dictionary[i]) },
        ["sequence"],
      );
  } else if (Array.isArray(value)) {
    for (const [index, tick] of value.entries())
      add(
        `${index + 1} ${tick.phase}`,
        tick,
        file.startsWith("agent-sync-registry-")
          ? ["transactions", "queries"]
          : [],
      );
  } else {
    for (const [name, row] of Object.entries(value)) {
      if (name === "__recordedOnHead" || name === "baseCommit") continue;
      if (
        [
          "billing-mainnet-only",
          "current-funding",
          "chat-result-network",
          "chat-result-credentials",
          "task-credits-spend",
        ].includes(file)
      ) {
        for (const [key, nested] of Object.entries(row as Row))
          add(`${name} / ${key}`, nested, sqlFields[file] ?? ["statements"]);
      } else add(name, row, sqlFields[file] ?? ["statements"]);
    }
  }
  return result;
}

export function recordingSummary(
  path: string,
  before: Buffer | undefined,
  after: Buffer,
) {
  const file = basename(path).replace(/\.base\.json$/, "");
  const old = before ? cases(file, JSON.parse(before.toString())) : new Map();
  const next = cases(file, JSON.parse(after.toString()));
  const business: string[] = [];
  const sql: string[] = [];
  for (const name of new Set([...old.keys(), ...next.keys()])) {
    const previous = old.get(name),
      current = next.get(name);
    if (
      !previous ||
      !current ||
      !isDeepStrictEqual(previous.business, current.business)
    )
      business.push(name);
    else if (!isDeepStrictEqual(previous.raw, current.raw)) sql.push(name);
  }
  return { business, sql };
}
