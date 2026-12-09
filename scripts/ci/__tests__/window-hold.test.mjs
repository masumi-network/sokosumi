import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "vitest";

const HOLD = new URL(
  "../../../packages/database/network-migrations/WINDOW-HOLD",
  import.meta.url,
);

// GitHub Actions sets GITHUB_EVENT_NAME for every step; a local run has none.
test("a held branch fails pull_request and merge_group runs while WINDOW-HOLD exists", () => {
  const event = process.env.GITHUB_EVENT_NAME;
  assert.ok(
    !existsSync(HOLD) || (event !== "pull_request" && event !== "merge_group"),
    `WINDOW-HOLD exists: this branch is held out of ${event} runs until the file is removed`,
  );
});
