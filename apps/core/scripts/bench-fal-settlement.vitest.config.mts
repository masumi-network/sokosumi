import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    include: ["scripts/bench-fal-settlement.test.ts"],
    setupFiles: ["src/test/setup.ts"],
    pool: "forks",
    execArgv: ["--expose-gc"],
    silent: false,
  },
});
