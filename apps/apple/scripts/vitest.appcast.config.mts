import { defineConfig } from "vitest/config";

import { localMaxWorkers } from "../../../scripts/test/vitest-workers.mjs";

export default defineConfig({
  test: {
    maxWorkers: localMaxWorkers,
    include: ["apps/apple/scripts/__tests__/appcast.test.ts"],
    // The Apple job sets the time limit for cold native tool runs.
    testTimeout: 0,
    hookTimeout: 0,
  },
});
