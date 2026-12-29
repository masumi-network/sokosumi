import { expect, it } from "vitest";

import { nearTests } from "../core-near-tests.mjs";

const FIRST_RULE = "src/routes/v1/first-rule.postgres.test.ts";
const tests = new Map([
  [FIRST_RULE, ""],
  ["src/routes/v1/tasks/post-network-tag.postgres.test.ts", ""],
  ["src/routes/v1/tasks/postpone.postgres.test.ts", ""],
  ["src/routes/v1/jobs/post.postgres.test.ts", ""],
  [
    "src/services/refund.postgres.test.ts",
    'import { refund } from "@/lib/credits/refund";',
  ],
  [
    "src/services/seats.postgres.test.ts",
    'const seats = await import(\n  "../helpers/seats"\n);',
  ],
  ["src/services/app.postgres.test.ts", 'import app from "@/app";'],
]);

it("selects a changed route's own tests, and not its neighbours'", () => {
  expect(nearTests(["src/routes/v1/tasks/post.ts"], tests)).toEqual([
    FIRST_RULE,
    "src/routes/v1/tasks/post-network-tag.postgres.test.ts",
  ]);
});

it("selects tests that import the changed file, by alias, path or index", () => {
  expect(
    nearTests(
      ["src/lib/credits/refund.ts", "src/helpers/seats.ts", "src/app/index.ts"],
      tests,
    ),
  ).toEqual([
    FIRST_RULE,
    "src/services/refund.postgres.test.ts",
    "src/services/seats.postgres.test.ts",
    "src/services/app.postgres.test.ts",
  ]);
});

it("selects a changed test, and nothing without a change in Core's source", () => {
  const changed = "src/routes/v1/jobs/post.postgres.test.ts";
  expect(nearTests([changed], tests)).toEqual([FIRST_RULE, changed]);
  expect(nearTests(["package.json"], tests)).toEqual([]);
});
