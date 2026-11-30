import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["apps/apple/scripts/__tests__/appcast.test.ts"],
    // The Apple job sets the time limit for cold native tool runs.
    testTimeout: 0,
    hookTimeout: 0,
  },
});
