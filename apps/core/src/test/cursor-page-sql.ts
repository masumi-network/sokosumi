import { expect } from "vitest";

import { recorded } from "./recorded-sql";

export async function recordCursorPage(
  request: () => Response | Promise<Response>,
) {
  let body: unknown;
  const { statements, error } = await recorded(async () => {
    const response = await request();
    body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
  });
  if (error) throw error;
  return { body, statements };
}

export function expectCursorPageSql(
  statements: Awaited<ReturnType<typeof recorded>>["statements"],
  table: string,
  // `null` for a request whose auth may add a timed write (an agent key's
  // throttled lastUsedAt update): the caller asserts the statements by role.
  statementCount: number | null,
  pageIds?: { retained: string; lookahead: string },
) {
  if (statementCount !== null) expect(statements).toHaveLength(statementCount);

  const fromTable = new RegExp(`\\bFROM\\s+"[^"]+"\\."${table}"`, "i");
  // These requests use limit=1. The look-ahead query binds LIMIT 2.
  const pageIndex = statements.findIndex(({ text, values }) => {
    const limit = /\bLIMIT\s+\$(\d+)/i.exec(text);
    return (
      fromTable.test(text) &&
      limit &&
      String(values[Number(limit[1]) - 1]) === "2"
    );
  });
  expect(pageIndex).toBeGreaterThanOrEqual(0);

  // The exact total is independent of the page. Project activity also uses
  // MAX for ranking, so check the display aggregates separately.
  const displayAggregate = /\b(?:COUNT|SUM|AVG|ARRAY_AGG|JSONB?_AGG)\s*\(/i;
  const totals = statements.filter(
    ({ text }) =>
      /^\s*SELECT\s+COUNT\(\*\)/i.test(text) && fromTable.test(text),
  );
  expect(totals).toHaveLength(1);
  const extras = statements.filter(
    (statement) =>
      !totals.includes(statement) && displayAggregate.test(statement.text),
  );
  if (!pageIds) {
    expect(extras).toEqual([]);
    return pageIndex;
  }
  for (const statement of extras) {
    expect(statements.indexOf(statement), statement.text).toBeGreaterThan(
      pageIndex,
    );
    expect(statement.values.flat(), statement.text).toContain(pageIds.retained);
  }

  expect(
    JSON.stringify(statements.slice(pageIndex + 1).map(({ values }) => values)),
  ).not.toContain(pageIds.lookahead);
  return pageIndex;
}
