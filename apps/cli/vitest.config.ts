import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    restoreMocks: true,
    // Let the subprocess fixtures' 5-second watchdog report its diagnostics.
    testTimeout: 10_000,
  },
});
