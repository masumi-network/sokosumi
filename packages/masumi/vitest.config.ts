import { defineConfig } from "vitest/config";

import { localMaxWorkers } from "../../scripts/test/vitest-workers.mjs";

export default defineConfig({
  test: {
    maxWorkers: localMaxWorkers,
    environment: "node",
    include: ["src/**/*.test.ts", "scripts/**/*.test.mjs"],
    passWithNoTests: true,
  },
});
