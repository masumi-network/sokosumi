import { resolve } from "node:path";
import { playwright } from "@vitest/browser-playwright";
import type { Page } from "playwright";
import { defineConfig, mergeConfig } from "vitest/config";
import baseConfig from "./vitest.config.mts";

const blockedRequests = new WeakMap<Page, string[]>();

export default mergeConfig(
  { resolve: baseConfig.resolve },
  defineConfig({
    define: { "process.env": JSON.stringify({ NODE_ENV: "development" }) },
    optimizeDeps: { entries: ["src/**/*.browser.test.{ts,tsx}"] },
    plugins: baseConfig.plugins,
    // Vite skips tsconfig paths for files excluded from the app typecheck.
    resolve: {
      alias: [
        {
          find: "@/app",
          replacement: resolve(import.meta.dirname, "src/app/(app)"),
        },
        {
          find: "@/messages",
          replacement: resolve(import.meta.dirname, "messages"),
        },
        { find: "@", replacement: resolve(import.meta.dirname, "src") },
      ],
    },
    test: {
      include: ["src/**/*.browser.test.{ts,tsx}"],
      setupFiles: ["src/test/setup.browser.ts"],
      fileParallelism: false,
      browser: {
        enabled: true,
        headless: true,
        provider: playwright(),
        commands: {
          async blockExternalRequests({ page }) {
            const blocked: string[] = [];
            blockedRequests.set(page, blocked);
            const origin = new URL(page.url()).origin;
            await page.route(
              (url) => url.origin !== origin,
              (route) => {
                const url = new URL(route.request().url());
                blocked.push(url.origin + url.pathname);
                return route.abort();
              },
            );
          },
          takeBlockedRequests({ page }) {
            return blockedRequests.get(page)?.splice(0) ?? [];
          },
          async setReducedMotion({ page }, reduce: boolean) {
            await page.emulateMedia({
              reducedMotion: reduce ? "reduce" : "no-preference",
            });
          },
          async serveReceiptPicture({ page }, url: string) {
            await page.route(url, (route) =>
              route.fulfill({
                contentType: "image/svg+xml",
                body: '<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="384"><rect width="1440" height="384" fill="black"/></svg>',
              }),
            );
          },
          async serveClampPicture({ page }) {
            // Playwright matches the most recently registered route first.
            await page.route(
              "https://image-fixture.invalid/chart.png",
              (route) =>
                route.fulfill({
                  contentType: "image/svg+xml",
                  body: '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="1440"><rect width="960" height="1440"/></svg>',
                }),
            );
          },
        },
        instances: [{ browser: "chromium" }, { browser: "webkit" }],
        viewport: { width: 1280, height: 800 },
        screenshotFailures: true,
      },
    },
  }),
);
