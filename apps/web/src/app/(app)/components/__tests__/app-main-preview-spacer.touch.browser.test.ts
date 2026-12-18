/**
 * On a Vercel preview, `main[data-app-main]::after` adds room to scroll past
 * the injected toolbar (`globals.css`). In WebKit the inner wrapper stops at
 * the main's height, so a long page overflows it and its rows sit over that
 * spacer. WebKit hit-tests the spacer as `main`, so a tap there missed the row
 * (You → Contacts and Files on an iPhone). Real WebKit touch, as on iOS.
 */
import { expect, it, onTestFinished } from "vitest";
import { commands } from "vitest/browser";

declare module "vitest/browser" {
  interface BrowserCommands {
    tapPreviewRow(label: string): Promise<void>;
  }
}

import {
  APP_MAIN_MOBILE_PT_CLASS,
  APP_SHELL_BELOW_HEADER_MD_MAX_HEIGHT_CLASS,
  APP_SHELL_BELOW_HEADER_MD_MIN_HEIGHT_CLASS,
} from "@/app/components/app-shell-safe-area";

/** The You page's rows, in its order. */
const ROWS = [
  "Credit history",
  "Agents",
  "Schedules",
  "Calendar",
  "Content Studio",
  "TikTok Studio",
  "Social posts",
  "SEO",
  "Ads",
  "Contacts",
  "Files",
  "Account",
  "Notification settings",
  "Billing",
  "Connections",
  "Developer",
  "Help",
  "Legal",
];

it("lets a tap reach every row of a page longer than the screen", async () => {
  expect([innerWidth, innerHeight]).toEqual([393, 659]);
  const rows = ROWS.map(
    (label) =>
      `<a href="#${encodeURIComponent(label)}" class="flex h-11 items-center px-3">${label}</a>`,
  ).join("");
  const host = document.createElement("div");
  document.body.append(host);
  const url = location.href;
  onTestFinished(() => {
    host.remove();
    history.replaceState(null, "", url);
  });
  host.innerHTML = `
      <main data-app-main class="app-scrollbar relative flex max-h-dvh min-h-dvh flex-1 flex-col overflow-x-hidden overflow-y-auto p-4 [scrollbar-gutter:stable] md:pt-4 ${APP_MAIN_MOBILE_PT_CLASS} ${APP_SHELL_BELOW_HEADER_MD_MIN_HEIGHT_CLASS} ${APP_SHELL_BELOW_HEADER_MD_MAX_HEIGHT_CLASS}">
        <div data-app-main-inner class="flex min-h-full flex-1 flex-col overflow-visible">
          <div class="flex min-h-full flex-1 flex-col">
            <div class="flex flex-1 flex-col">
              <div class="w-full pb-6">
                <div class="h-72">You header and credits</div>
                <nav class="border-border divide-border divide-y overflow-hidden rounded-lg border">${rows}</nav>
              </div>
            </div>
            <div class="pointer-events-none shrink-0 h-[calc(4rem+max(0.75rem,env(safe-area-inset-bottom)))]"></div>
          </div>
        </div>
      </main>
`;
  await new Promise(requestAnimationFrame);
  host.append(document.createElement("vercel-live-feedback"));
  const main = document.querySelector("main") as HTMLElement;
  const inner = main.firstElementChild as HTMLElement;
  const top = inner.offsetTop + inner.offsetHeight;
  const bottom =
    top + Number.parseFloat(getComputedStyle(main, "::after").height);
  const overlapping = [...main.querySelectorAll("a")]
    .filter((a) => a.offsetTop + a.offsetHeight > top && a.offsetTop < bottom)
    .map((a) => a.textContent);

  expect(overlapping.length).toBeGreaterThan(0);
  for (const label of ROWS) {
    host
      .querySelector(`a[href="#${encodeURIComponent(label)}"]`)!
      .scrollIntoView({ block: "center" });
    await commands.tapPreviewRow(label);
    await expect
      .poll(() => decodeURIComponent(location.hash.slice(1)), {
        message: `tap on ${label} (overlapping the spacer: ${overlapping.join(", ")})`,
      })
      .toBe(label);
  }
});
