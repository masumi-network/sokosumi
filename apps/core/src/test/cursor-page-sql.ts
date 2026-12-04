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
  statementCount: number,
  lookaheadId?: string,
) {
  expect(statements).toHaveLength(statementCount);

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
  expect(
    statements
      .slice(0, pageIndex + 1)
      .filter(
        (statement) =>
          !totals.includes(statement) && displayAggregate.test(statement.text),
      ),
  ).toEqual([]);

  if (lookaheadId) {
    expect(
      JSON.stringify(
        statements.slice(pageIndex + 1).map(({ values }) => values),
      ),
    ).not.toContain(lookaheadId);
  }
}
