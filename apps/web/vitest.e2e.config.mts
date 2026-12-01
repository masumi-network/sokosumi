import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["e2e/*.test.ts"],
    // The preview specs share mail.tm's request budget.
    fileParallelism: false,
    // Browser interactions and mailbox polling have their own time budgets.
    testTimeout: 0,
    hookTimeout: 0,
  },
});
