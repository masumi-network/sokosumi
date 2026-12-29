import { expect, it } from "vitest";

import apiV1 from "@/routes/v1/index";
import { fill, sweptOperations } from "@/test-fixtures/first-rule-paths";

it("has a value for every path parameter the first-rule sweep fills", () => {
  const { operations } = sweptOperations(apiV1.routes);
  const unknown = new Set<string>();
  for (const { path } of operations.values()) fill(path, unknown);
  expect(operations.size).toBeGreaterThan(0);
  // Add the parameter to `test-fixtures/first-rule-paths.ts`.
  expect([...unknown]).toEqual([]);
});
