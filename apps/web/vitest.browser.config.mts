import { resolve } from "node:path";
import { playwright } from "@vitest/browser-playwright";
import { devices, type Page } from "playwright";
import { defineConfig, mergeConfig } from "vitest/config";
import baseConfig from "./vitest.config.mts";

const touch = ["src/**/*.touch.browser.test.{ts,tsx}"];
const blockedRequests = new WeakMap<Page, string[]>();
const mailRequests = new WeakMap<Page, string[]>();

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
          find: "@/auth",
          replacement: resolve(import.meta.dirname, "src/app/(auth)"),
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
          async tapPreviewRow({ page, iframe }, label: string) {
            const box = await iframe
              .getByRole("link", { name: label, exact: true })
              .boundingBox();
            if (!box) throw new Error(label + " is hidden");
            await page.touchscreen.tap(
              box.x + box.width / 2,
              box.y + box.height / 2,
            );
          },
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
          // What frames in a test send to the network, our own origin included.
          // A route, not `page.on("request")`: that also reports requests the
          // frame's own policy stops.
          async watchMailRequests({ page }) {
            if (mailRequests.has(page)) return;
            mailRequests.set(page, []);
            await page.route("**/*", (route) => {
              const request = route.request();
              if (!request.frame().parentFrame()?.parentFrame())
                return route.fallback();
              mailRequests.get(page)?.push(request.url());
              return route.abort();
            });
          },
          takeMailRequests({ page }) {
            return mailRequests.get(page)?.splice(0) ?? [];
          },
          async openMailLink({ page, iframe }, name: string) {
            await page
              .context()
              .route("https://link.invalid/**", (route) =>
                route.fulfill({ contentType: "text/html", body: "offer" }),
              );
            const [popup] = await Promise.all([
              page.context().waitForEvent("page"),
              iframe
                .frameLocator('iframe[title="mail"]')
                .getByRole("link", { name })
                .click(),
            ]);
            await popup.waitForURL("https://link.invalid/**");
            const seen = await popup.evaluate(() => ({
              hasOpener: window.opener !== null,
              referrer: document.referrer,
            }));
            const url = popup.url();
            await popup.close();
            return { url, ...seen };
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
        instances: (["chromium", "webkit"] as const).flatMap((browser) => [
          { browser, exclude: touch },
          {
            browser,
            name: browser + "-touch",
            include: touch,
            provider: playwright({ contextOptions: devices["iPhone 15"] }),
            viewport: devices["iPhone 15"].viewport,
          },
        ]),
        viewport: { width: 1280, height: 800 },
        screenshotFailures: true,
      },
    },
  }),
);
