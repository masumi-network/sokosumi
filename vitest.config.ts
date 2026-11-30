import { defineConfig } from "vitest/config";

import { localMaxWorkers } from "./scripts/test/vitest-workers.mjs";

export default defineConfig({
  test: {
    maxWorkers: localMaxWorkers,
    include: [
      "scripts/**/*.test.{mjs,ts}",
      ".agents/skills/create-new-in-sokosumi/render.test.mjs",
    ],
    restoreMocks: true,
    unstubEnvs: true,
    // Keep the existing time budgets for shell commands and browser runs.
    testTimeout: 0,
    hookTimeout: 0,
  },
});
