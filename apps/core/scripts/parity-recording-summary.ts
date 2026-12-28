import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  readerSqlPaths,
  renumberRecordedIds,
  sqlFieldsFor,
  withoutRecordedFields,
} from "../src/test/recorded-fields";

type Row = Record<string, unknown>;

function cases(file: string, value: Row) {
  const result = new Map<string, { raw: unknown; business: unknown }>();
  function add(name: string, raw: unknown, fields = sqlFieldsFor(file)) {
    result.set(name, {
      raw,
      business: renumberRecordedIds(withoutRecordedFields(raw, fields)),
    });
  }
  if (file.endsWith(".http.json")) {
    add("HTTP requests", value, []);
  } else if (file === "reads-original-task") {
    add("original Task Job include", value);
  } else if (file === "readers") {
    const business = withoutRecordedFields(
      value,
      Object.values(readerSqlPaths).map((path) => path.join(".")),
    ) as Row;
    for (const [key, row] of Object.entries(value))
      result.set(key, {
        raw: row,
        business: Object.hasOwn(business, key)
          ? renumberRecordedIds(business[key])
          : null,
      });
  } else if (file.startsWith("base-") || file === "purge-mainnet") {
    add(
      file,
      value,
      sqlFieldsFor(file.startsWith("base-") ? "source-import" : file),
    );
  } else if (file === "mainnet-only-feature") {
    const families = value.originMainStatementsByFamily as Row;
    for (const [name, row] of Object.entries(
      value.expectedStatusAndProviders as Record<string, Row>,
    ))
      add(name, { ...row, statementPrefixes: families[name] });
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
        row && typeof row === "object" && !Array.isArray(row)
          ? {
              ...row,
              ...(Array.isArray(row.outside)
                ? { outside: row.outside.map(expand) }
                : {}),
              ...(Array.isArray(row.transactions)
                ? {
                    transactions: row.transactions.map(
                      (tx: [number, ...unknown[]][]) => tx.map(expand),
                    ),
                  }
                : {}),
            }
          : row,
      );
    }
  } else if (Array.isArray(value.ticks) && Array.isArray(value.sql)) {
    const dictionary = value.sql;
    for (const tick of value.ticks)
      add(
        tick.phase,
        { ...tick, sequence: tick.sequence.map((i: number) => dictionary[i]) },
        sqlFieldsFor("agent-sync-readiness"),
      );
  } else if (Array.isArray(value)) {
    for (const [index, tick] of value.entries())
      add(
        `${index + 1} ${tick.phase}`,
        tick,
        file.startsWith("agent-sync-registry-")
          ? sqlFieldsFor("agent-sync-registry")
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
          add(`${name} / ${key}`, nested);
      } else add(name, row);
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
