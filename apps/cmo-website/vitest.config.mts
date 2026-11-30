import { defineConfig } from "vitest/config";

import { localMaxWorkers } from "../../scripts/test/vitest-workers.mjs";

export default defineConfig({
  test: {
    maxWorkers: localMaxWorkers,
    include: ["scripts/test-*.mjs"],
  },
});
