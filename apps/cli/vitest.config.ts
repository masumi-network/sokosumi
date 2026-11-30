import { defineConfig } from "vitest/config";

import { localMaxWorkers } from "../../scripts/test/vitest-workers.mjs";

export default defineConfig({
  test: {
    maxWorkers: localMaxWorkers,
    include: ["test/**/*.test.ts"],
    restoreMocks: true,
    // Let the subprocess fixtures' 5-second watchdog report its diagnostics.
    testTimeout: 10_000,
  },
});
