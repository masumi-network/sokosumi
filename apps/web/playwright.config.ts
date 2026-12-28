import { defineConfig } from "@playwright/test";

import { resolveBaseUrl } from "./e2e/base-url.ts";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  outputDir: "./e2e/results/playwright",
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  globalSetup: "./e2e/global-setup.ts",
  // A test that passes only on retry stays green: report it and keep its trace.
  reporter: process.env.CI
    ? [
        ["dot"],
        ["html", { open: "never", outputFolder: "./e2e/results/report" }],
        ["./e2e/unstable-reporter.ts"],
      ]
    : "list",
  use: {
    baseURL: resolveBaseUrl(process.env),
    trace: process.env.CI ? "retain-on-failure-and-retries" : "off",
  },
  projects: [
    { name: "phone", use: { viewport: { width: 375, height: 812 } } },
    { name: "tablet", use: { viewport: { width: 768, height: 1024 } } },
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
  ],
});
