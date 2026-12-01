import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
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
