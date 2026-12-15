import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "src/**/*.test.ts",
      "scripts/*.test.ts",
      "scripts/network-rehearsal/*.test.ts",
      "scripts/network-deploy/*.test.ts",
      "scripts/baseline-reference/*.test.ts",
    ],
    passWithNoTests: true,
  },
});
