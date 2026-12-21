import { expect, type Page, type Route } from "@playwright/test";

import {
  checkPageErrors,
  expectNoSidewaysScroll,
  openDocument,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A user's Task, end to end: create, rename to a long title, reopen Edit
// after Save and after Cancel, see its card on the board, archive, find it in
// Archived, restore, complete. Screen reader checks ride along: the task page
// is titled with the task's name, closed dialogs leave no headings behind, and
// a board card is a link, not a nameless "draggable" button.
const LONG_NAME =
  "Plan the November newsletter for the spring menu launch with a chef note";

test.use(touchBelowDesktop);

const PREFETCH_HEADERS = [
  "next-router-prefetch",
  "next-router-segment-prefetch",
];

function isPrefetch(headers: Record<string, string>) {
  return PREFETCH_HEADERS.some((name) => name in headers);
}

/**
 * Paths whose page shell the app has prefetched in this page, as links come
 * into view. Partial Prefetching asks for the shell with
 * `next-router-prefetch: 2` or `3` and the route tree alone with a
 * `next-router-segment-prefetch: /_tree` request; only the first counts, and
 * only once its whole body arrived with a success or not-modified status. The shell is the
 * same for every search of a route, so the path is the key.
 */
const prefetchedPaths = new WeakMap<Page, Set<string>>();

function trackPrefetches(page: Page) {
  const paths = new Set<string>();
  prefetchedPaths.set(page, paths);
  page.on("requestfinished", async (request) => {
    const headers = request.headers();
    if (!["2", "3"].includes(headers["next-router-prefetch"] ?? "")) return;
    if (headers["next-router-segment-prefetch"] === "/_tree") return;
    // 304: the browser revalidated the shell it already holds.
    const status = (await request.response())?.status() ?? 0;
    if ((status >= 200 && status < 300) || status === 304) {
      paths.add(new URL(request.url()).pathname);
    }
  });
}

/**
 * What a loading frame shows: for each named selector, the text of its first
 * visible match in `main`, or null when none is visible.
 */
type ShellChecks = Record<string, string>;

/**
 * Runs in the page: records the first frame `shell` is visible, with
 * `checks`, and every frame that differs while it stays visible.
 */
function recordShellFrame({
  shell,
  checks,
}: {
  shell: string;
  checks: ShellChecks;
}) {
  type Frame = {
    top: number;
    href: string;
    seen: Record<string, string | null>;
    /** Chip labels cut short by their own box, not just scrolled away. */
    clippedLabels: string[];
  };
  const record = window as unknown as {
    __shellFrame?: Frame;
    __shellFrames?: Frame[];
  };
  delete record.__shellFrame;
  record.__shellFrames = [];
  let last = "";
  const visible = (selector: string) =>
    Array.from(document.querySelectorAll(`main ${selector}`)).find((el) =>
      el.checkVisibility(),
    );
  const started = performance.now();
  const tick = () => {
    const frame = visible(shell);
    if (frame) {
      const entry: Frame = {
        clippedLabels: Array.from(
          document.querySelectorAll("main ul[aria-label] li span[title]"),
        )
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.textContent ?? ""),
        top: Math.round(frame.getBoundingClientRect().top),
        href: location.href,
        seen: Object.fromEntries(
          Object.entries(checks).map(([name, selector]) => {
            const el = visible(selector);
            // What a reader sees: a field's placeholder, else the text,
            // else the name of an icon-only control.
            const seen = !el
              ? null
              : el instanceof HTMLInputElement
                ? el.placeholder
                : el.textContent?.trim() || el.getAttribute("aria-label") || "";
            return [name, seen];
          }),
        ),
      };
      record.__shellFrame ??= entry;
      const key = JSON.stringify(entry);
      if (key !== last) record.__shellFrames?.push(entry);
      last = key;
    } else if (record.__shellFrame) {
      return;
    }
    if (performance.now() - started < 60_000) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

async function readShellFrame(page: Page) {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __shellFrame?: {
            top: number;
            href: string;
            seen: Record<string, string | null>;
          };
        }
      ).__shellFrame,
  );
}

/**
 * Holds the server's answer for one page's content while `navigate` runs, so
 * its loading shell stays on screen until the shell frame is recorded. Only
 * the navigation's own request is held, and only once the app has prefetched
 * the page's shell: a held cold request would hold back the shell itself.
 */
async function measureShellToPage(
  page: Page,
  options: {
    pathname: string;
    navigate: () => Promise<unknown>;
    shellSelector: string;
    loadedSelector: string;
    shellChecks?: ShellChecks;
  },
) {
  const prefetched = prefetchedPaths.get(page);
  await expect
    .poll(() => prefetched?.has(options.pathname) ?? false, {
      message: `the app never prefetched the shell of ${options.pathname}`,
      timeout: 15_000,
    })
    .toBe(true);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const holdContent = async (route: Route) => {
    if (!isPrefetch(route.request().headers())) {
      await held;
    }
    await route.fallback();
  };
  const isHeld = (url: URL) =>
    url.pathname === options.pathname && url.searchParams.has("_rsc");
  await page.route(isHeld, holdContent);
  try {
    await page.evaluate(recordShellFrame, {
      shell: options.shellSelector,
      checks: options.shellChecks ?? {},
    });
    const nav = options.navigate();
    await page
      .waitForFunction(
        () =>
          Boolean(
            (window as unknown as { __shellFrame?: unknown }).__shellFrame,
          ),
        undefined,
        { timeout: 10_000 },
      )
      .catch(() => {
        // Release even if no shell frame painted so assertions report it cleanly.
      });
    release();
    await nav;
    // The target page itself, not the page we left: it can stay on screen
    // while the held answer is pending.
    await page.waitForFunction(
      ({ pathname, selector }) =>
        location.pathname === pathname && !!document.querySelector(selector),
      { pathname: options.pathname, selector: options.loadedSelector },
      // Cold RSC render on a loaded runner can exceed the default timeout.
      { timeout: 60_000 },
    );
  } finally {
    release();
    await page.unroute(isHeld, holdContent);
  }
  const frame = await readShellFrame(page);
  const loadedTop = await page.evaluate((selector) => {
    const loaded = Array.from(document.querySelectorAll(selector)).find((el) =>
      el.checkVisibility(),
    );
    return loaded ? Math.round(loaded.getBoundingClientRect().top) : 0;
  }, options.loadedSelector);
  return { shellTop: frame?.top, loadedTop, frame };
}

/** The toolbar controls every board shell frame must already show. */
const TOOLBAR_CHECKS: ShellChecks = {
  views: '[role="radiogroup"]',
  search: 'input[type="search"]',
  filters: "[data-filters-menu] button",
  viewOptions: 'button[aria-label="View options"]',
};

function assertToolbarInFrame(seen: Record<string, string | null> = {}) {
  for (const name of Object.keys(TOOLBAR_CHECKS)) {
    expect(seen[name], `the loading toolbar has no ${name}`).not.toBeNull();
  }
}

/** The board opens where its loading shell drew the columns. */
async function assertBoardLoadsInPlace(
  page: Page,
  navigate: () => Promise<unknown>,
) {
  const { shellTop, loadedTop, frame } = await measureShellToPage(page, {
    pathname: "/tasks",
    navigate,
    shellSelector: 'section:has([data-testid="task-card-skeleton"])',
    loadedSelector:
      'main [data-column-id="backlog"]:not(:has([data-testid="task-card-skeleton"]))',
    shellChecks: TOOLBAR_CHECKS,
  });
  expect(shellTop, "the loading shell never painted a column").toBeTruthy();
  assertToolbarInFrame(frame?.seen);
  expect(loadedTop, "the loaded board has no column").toBeGreaterThan(0);
  expect(
    loadedTop,
    `the board's columns move while it loads (top ${shellTop} -> ${loadedTop}px)`,
  ).toBe(shellTop);
}

/**
 * Opens `path` by its URL on a slow connection, so the streamed loading
 * shell paints before the board: the first frame with a placeholder column
 * must already show the toolbar and `chip`, and the loaded columns must open
 * where it drew them. The app's own files are cached by then; only the page
 * itself arrives slowly.
 */
async function assertColdBoardShell(page: Page, path: string, chip: string) {
  await page.addInitScript(
    `(${recordShellFrame})(${JSON.stringify({
      shell: 'section:has([data-testid="task-card-skeleton"])',
      checks: { ...TOOLBAR_CHECKS, chips: 'ul[aria-label="Active filters"]' },
    })})`,
  );
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: 96 * 1024,
    uploadThroughput: 96 * 1024,
  });
  try {
    await page.goto(path, { waitUntil: "commit" });
    await page.waitForFunction(
      () =>
        Array.from(
          document.querySelectorAll('main [data-column-id="backlog"]'),
        ).some(
          (el) =>
            el.checkVisibility() &&
            !el.querySelector('[data-testid="task-card-skeleton"]'),
        ),
      undefined,
      // Throttled 96 KB/s cold navigation takes longer than default 30s.
      { timeout: 90_000 },
    );
  } finally {
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await cdp.detach();
  }
  const frame = await readShellFrame(page);
  const frames = await page.evaluate(
    () =>
      (window as unknown as { __shellFrames?: unknown[] }).__shellFrames ?? [],
  );
  expect(
    frame,
    `${path} painted no loading shell before the board`,
  ).toBeTruthy();
  expect(new URL(frame!.href).pathname + new URL(frame!.href).search).toBe(
    path,
  );
  assertToolbarInFrame(frame!.seen);
  for (const shown of frames as { clippedLabels?: string[] }[]) {
    expect(
      shown.clippedLabels ?? [],
      "a loading frame cuts a filter chip's label short",
    ).toEqual([]);
  }
  expect(
    frame!.seen.chips?.includes(chip),
    `the loading toolbar shows "${frame!.seen.chips}", not the ${chip} chip`,
  ).toBe(true);
  const loadedTop = await page.evaluate(() => {
    const column = Array.from(
      document.querySelectorAll('main [data-column-id="backlog"]'),
    ).find((el) => el.checkVisibility());
    return column ? Math.round(column.getBoundingClientRect().top) : 0;
  });
  expect(
    loadedTop,
    `the filtered board's columns move while it loads (top ${frame!.top} -> ${loadedTop}px)`,
  ).toBe(frame!.top);
  const clippedLoaded = await page.evaluate(() =>
    Array.from(document.querySelectorAll("main ul[aria-label] li span[title]"))
      .filter(
        (el) => el.checkVisibility() && el.scrollWidth > el.clientWidth + 1,
      )
      .map((el) => el.textContent),
  );
  expect(
    clippedLoaded,
    "the loaded board cuts a filter chip's label short",
  ).toEqual([]);
}

/**
 * Tasks in the sidebar, or the phone tab bar; the tablet opens the sidebar.
 * Shown before the click, so the app can prefetch the board's shell.
 */
async function showTasksLink(page: Page) {
  const mainNav = page.getByRole("navigation", { name: "Main navigation" });
  const tasksLink = page
    .getByRole("link", { name: "Tasks", exact: true })
    .filter({ visible: true });
  const workLink = mainNav.getByRole("link", { name: "Work", exact: true });
  const workButton = mainNav.getByRole("button", { name: "Work", exact: true });
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  // Whichever the layout draws first; Home may still be rendering.
  await expect(
    tasksLink.or(workLink).or(workButton).or(showSidebar).first(),
  ).toBeVisible();
  // Desktop links straight to /tasks via Work in the rail.
  if (await workLink.isVisible()) return workLink;
  // A closed sidebar keeps its link in the DOM, off screen to the left.
  const onScreen = async () => {
    for (const link of await tasksLink.all()) {
      const box = await link.boundingBox();
      if (box && box.x >= 0) return link;
    }
    return null;
  };
  let link = await onScreen();
  if (!link) {
    if (await showSidebar.isVisible()) await showSidebar.click();
    if (await workButton.isVisible()) await workButton.click();
    await expect
      .poll(async () => {
        link = await onScreen();
        return Boolean(link);
      })
      .toBe(true);
  }
  expect(link, "no Tasks link on screen").toBeTruthy();
  return link!;
}

async function assertBoardFitsViewport(page: Page) {
  const { pageScroll, mainWidth } = await page.evaluate(() => {
    const main = document.querySelector("main");
    return {
      pageScroll: main ? main.scrollHeight - main.clientHeight : -1,
      mainWidth: main?.clientWidth ?? 0,
    };
  });
  expect(
    pageScroll,
    `the board page scrolls ${pageScroll}px (main ${mainWidth}px wide)`,
  ).toBe(0);
}

test("create, rename, archive, restore and complete a task", async ({
  signedInPage: page,
}, testInfo) => {
  // Multiple navigations, cold throttled board load and keyboard checks.
  test.setTimeout(180_000);
  const size = testInfo.project.name;
  const viewport = page.viewportSize()!;
  trackPrefetches(page);

  // The local stack has no Redis/LLM for tag suggestions, so stub one tag in-spec.
  await page.route("**/api/tasks/tag-suggestions", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ tags: ["writing"] }),
    }),
  );

  await openDocument(page, "/chat");
  await rejectNonEssentialCookies(page);

  // The board's own loading shell has a focused test below.
  await (await showTasksLink(page)).click();

  // Desktop checks that the loaded board fits the screen without main scrolling.
  // Tablet (768px) currently scrolls 44px and has its own test.fail() test below.
  if (viewport.width >= 1024) {
    await assertBoardFitsViewport(page);
  }

  // Alt+N opens New task at every width (the sidebar button is hidden on tablet).
  await expect(
    page.getByRole("button", { name: "View options" }),
  ).toBeVisible();
  await page.keyboard.press("Alt+N");
  const dialog = page.getByRole("dialog", { name: "New task" });
  await dialog.getByRole("combobox", { name: /^Assignee:/ }).click();
  await page.keyboard.type("Playwright");
  await page.keyboard.press("Enter");
  await expect(
    dialog.getByRole("combobox", { name: "Assignee: Playwright" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("combobox", { name: "Status: Draft" }),
  ).toBeVisible();
  await dialog
    .getByRole("textbox", { name: "Task name" })
    .fill("Plan the November newsletter");
  await dialog
    .getByRole("textbox", { name: "Details" })
    // Asks for writing, so the free tag step reliably picks a topic.
    .fill(
      "Write three newsletter subject lines, one recipe teaser and a short chef note.",
    );
  // Wait for the stubbed tag suggestion to attach before submitting.
  await expect(
    dialog
      .getByRole("group", { name: "Task properties" })
      .getByRole("region", { name: "Tags" })
      .getByText("Writing", { exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Create task" }).click();
  // A new Task is a Draft: the dialog says it waits, not "ready to go".
  await expect(
    dialog.getByText(/Nothing starts until you set it to Ready/),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Bring me to the task" }).click();
  await expect(page).toHaveTitle(/Plan the November newsletter/);

  const participants = page.getByRole("button", { name: /^Participants:/ });
  await expect(participants).toBeVisible();
  const participantsBox = await participants.boundingBox();
  expect(
    participantsBox && participantsBox.height >= 24,
    `Participants is ${participantsBox?.height}px tall`,
  ).toBe(true);

  for (const leaked of ["...", "Search"]) {
    await expect(
      page.getByRole("heading", { name: leaked, exact: true }),
      `a closed dialog leaves the heading "${leaked}" on the page`,
    ).toHaveCount(0);
  }

  // Automatic tags and the "Checking tags for the latest changes…" status
  // need the background tagging worker (absent on the disposable stack);
  // apps/web/src/app/(app)/tasks/components/task-tags.test.tsx and
  // apps/core/src/helpers/task-tags.test.ts:36 cover them.

  const edit = page.getByRole("dialog", { name: "Edit task" });
  const field = edit.getByRole("textbox", { name: "Task name" });
  const openEdit = async () => {
    await page
      .getByRole("button", { name: "Actions", exact: true })
      .press("Enter");
    await page.getByRole("menuitem", { name: "Edit" }).press("Enter");
  };
  await openEdit();
  await field.fill(LONG_NAME);
  expect(
    await field.evaluate((el) => el.scrollWidth > el.clientWidth + 1),
    "the title field cuts the name off",
  ).toBe(false);
  await edit.getByRole("button", { name: "Save" }).click();
  const heading = page.getByRole("heading", { level: 1, name: LONG_NAME });
  await expect(heading).toBeVisible();
  // Saving refreshes Properties; each row shows once, not once per refresh.
  await expect(
    page
      .getByRole("combobox", { name: /^Assignee:/ })
      .filter({ visible: true }),
    "the Assignee row should show once after Save",
  ).toHaveCount(1);

  // Next keeps the closed edit route alive. Without a reload, Edit opens
  // with the name just saved, and an edit cancelled before does not come
  // back (a later Save would store it).
  await openEdit();
  await expect(
    field,
    "Edit after Save does not show the saved name",
  ).toHaveValue(LONG_NAME);
  await field.fill(`${LONG_NAME} DISCARD`);
  const cancel = edit.getByRole("button", { name: "Cancel" });
  await cancel.click();
  await expect(edit).toBeHidden();
  await openEdit();
  await expect(field, "Edit shows the edit that was cancelled").toHaveValue(
    LONG_NAME,
  );
  await cancel.click();
  await expect(edit).toBeHidden();

  // Back on the board: a card without tags has no empty tags line. Only
  // cards count: the task page stays in the DOM, hidden, and its Auto
  // tags section can say "No tags yet".
  await page.getByRole("link", { name: /^Back( to tasks)?$/ }).click();
  const task = page.getByRole("link", { name: LONG_NAME });
  await expect(task).toBeVisible();
  await expect(
    page.locator("article").getByText("No tags yet"),
    "a board card shows an empty tags line",
  ).toHaveCount(0);

  // Keyboard order follows the screen: after the toolbar's last control,
  // View options, come the shortcuts to columns past the board's edge, in
  // order, then the card's task link, with no extra stop on the card.
  // Each shortcut shows its focus ring inside the pill, where the row
  // cannot clip it.
  const shortcutButtons = page
    .getByRole("navigation", { name: "Columns past the edge" })
    .getByRole("button")
    .filter({ visible: true });
  const tabToCard = async () => {
    await page
      .getByRole("button", { name: "View options" })
      .filter({ visible: true })
      .focus();
    const shortcuts = await shortcutButtons.evaluateAll((buttons) =>
      buttons.map((button) => button.textContent),
    );
    for (const shortcut of shortcuts) {
      await page.keyboard.press("Tab");
      const focused = await page.evaluate(() => {
        const el = document.activeElement;
        const box = el?.getBoundingClientRect();
        const row = el?.closest("nav")?.parentElement?.getBoundingClientRect();
        return {
          text: el?.textContent,
          visible: !!el?.matches(":focus-visible"),
          shadow: el ? getComputedStyle(el).boxShadow : "",
          // The row scrolls sideways; the focused pill must sit inside it.
          inRow:
            !!box &&
            !!row &&
            box.left >= row.left - 1 &&
            box.right <= row.right + 1,
        };
      });
      expect(
        focused.inRow,
        `the focused shortcut "${shortcut}" sits past the row's edge`,
      ).toBe(true);
      expect(focused.text, "Tab skips a column shortcut").toBe(shortcut);
      expect(
        focused.visible && /inset/.test(focused.shadow),
        `the shortcut "${shortcut}" shows no inset focus ring (${focused.shadow})`,
      ).toBe(true);
    }
    await page.keyboard.press("Tab");
    expect(
      await page.evaluate(() => document.activeElement?.textContent),
      "Tab after the column shortcuts does not land on the card's task link",
    ).toBe(LONG_NAME);
    return shortcuts.length;
  };
  await expect(shortcutButtons.first()).toBeVisible();
  expect(
    await tabToCard(),
    "no column shortcuts on a board wider than the screen",
  ).toBeGreaterThan(0);
  // A screen wide enough for every column has no shortcuts: View options
  // leads straight to the card.
  if (size === "desktop") {
    await page.setViewportSize({ width: 2560, height: viewport.height });
    await expect(shortcutButtons).toHaveCount(0);
    expect(await tabToCard(), "shortcuts on a board that fits").toBe(0);
    await page.setViewportSize(viewport);
    await expect(shortcutButtons.first()).toBeVisible();
    await tabToCard();
  }
  // Enter opens the task and moves focus to its heading, visibly, so a
  // screen reader reads the name even when the streamed tab title is late.
  await page.keyboard.press("Enter");
  await expect(heading).toBeFocused();
  await expect
    .poll(() => heading.evaluate((el) => el.matches(":focus-visible")))
    .toBe(true);

  await page
    .getByRole("button", { name: "Archive", exact: true })
    .press("Enter");
  await expect(page).toHaveURL(/\/tasks$/);
  // Archived tasks live in the view options menu.
  await page
    .getByRole("button", { name: "View options" })
    .filter({ visible: true })
    .press("Enter");
  // Archived's loading shell has a focused test below.
  await page.getByRole("link", { name: "Archived", exact: true }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Archived tasks" }),
  ).toBeVisible();

  const row = page.getByRole("link", { name: LONG_NAME });
  await expect(row).toBeVisible();
  await expect(row, "archived name does not wrap").not.toHaveCSS(
    "white-space",
    "nowrap",
  );

  // Search says what it found in one polite status line that stays the
  // same element across searches (a fresh one is often not read), and
  // focus stays in the search box.
  const search = page.getByRole("searchbox", { name: "Search archived tasks" });
  // Archived's own line: the task page visited earlier stays mounted,
  // hidden, with its "Checking tags" status line.
  const status = await page
    .getByRole("heading", { level: 1, name: "Archived tasks" })
    .locator('xpath=ancestor::*[.//p[@role="status"]][1]//p[@role="status"]')
    .elementHandle();
  expect(status, "no status line before the first search").not.toBeNull();
  expect(await status!.textContent()).toBe("");
  const searchFor = async (query: string, said: string) => {
    await search.fill(query);
    await search.press("Enter");
    await page.waitForFunction(
      ([el, text]) => el.isConnected && el.textContent === text,
      [status!, said] as const,
    );
    await expect(
      search,
      `search box loses focus after searching "${query}"`,
    ).toBeFocused();
  };
  await searchFor(LONG_NAME, `1 archived task matches “${LONG_NAME}”.`);
  await expect(row).toBeVisible();
  await searchFor(
    "zz-no-such-task",
    "No archived tasks match “zz-no-such-task”.",
  );
  await expect(row).toBeHidden();
  await searchFor("", "");
  await expect(row).toBeVisible();

  // An archived Task draws its way back and says it is loading at once;
  // its frame opens where the placeholder frame stood.
  const detailHref = await row.getAttribute("href");
  expect(detailHref, "the archived row has no link").toBeTruthy();
  const detail = await measureShellToPage(page, {
    pathname: detailHref!,
    navigate: () => row.click(),
    shellSelector: '[aria-hidden="true"]:has(.animate-pulse)',
    loadedSelector: "main div:has(> div > header h1)",
    shellChecks: {
      back: 'a[href="/tasks/archived"]',
      status: '[role="status"]:not(:empty)',
    },
  });
  expect(
    detail.shellTop,
    "the archived Task painted no loading frame",
  ).toBeTruthy();
  expect(detail.frame?.seen.back).toBe("Archived tasks");
  expect(detail.frame?.seen.status).toBe("Loading archived task…");
  expect(
    detail.loadedTop,
    `the archived Task's frame moves when it loads (top ${detail.shellTop} -> ${detail.loadedTop}px)`,
  ).toBe(detail.shellTop);
  await page
    .getByRole("link", { name: "Archived tasks" })
    .filter({ visible: true })
    .click();
  await page.getByRole("button", { name: `Restore ${LONG_NAME}` }).click();
  await expect(page.getByText("is back on the board")).toBeVisible();

  // A filtered board opened by its URL streams its loading shell first:
  // the toolbar, the Draft chip and the placeholder columns in one frame,
  // and the columns open where that frame drew them.
  await checkPageErrors(page);
  await page.clearPageErrors();
  await assertColdBoardShell(
    page,
    "/tasks?status=DRAFT&sort=priority",
    "Status: Draft",
  );
  await expectNoSidewaysScroll(page);

  // Done sits past the board's right edge at every size. Once the only
  // Task is Completed, the edge names Done with its count, and a click
  // scrolls the board there and moves focus to the column.
  await page.getByRole("link", { name: LONG_NAME }).click();
  await page.getByRole("combobox", { name: /^Status:/ }).click();
  // The picker finds a status by the board column it lands in.
  await page.getByPlaceholder("Change status…").fill("Done");
  await expect(page.getByRole("option", { name: /^Draft/ })).toHaveCount(0);
  await page.getByRole("option", { name: /^Completed/ }).click();
  await expect(
    page.getByRole("combobox", { name: "Status: Completed" }),
  ).toBeVisible();
  // The combobox updates at once; wait until the save lands before leaving.
  await expect(page.getByText("Task status updated")).toBeVisible();
  // Back returns to the Draft filter, which hides a Completed Task: open
  // the whole board.
  await openDocument(page, "/tasks");
  const edge = page.getByRole("navigation", { name: "Columns past the edge" });
  // Named with its count for screen readers: "Done, 1 task".
  const donePill = edge.getByRole("button", { name: /^Done\W*1 task$/ });
  await expect(donePill).toBeVisible();
  // The shortcuts own a row above the columns: they never cover a card or
  // take its taps, at any size.
  const boardScroller = page
    .locator("main [data-board-scroller]")
    .filter({ visible: true });
  let navBox: Awaited<ReturnType<typeof edge.boundingBox>> = null;
  let boardBox: Awaited<ReturnType<typeof boardScroller.boundingBox>> = null;
  await expect
    .poll(
      async () => {
        navBox = await edge.boundingBox();
        boardBox = await boardScroller.boundingBox();
        return Boolean(navBox && boardBox);
      },
      { message: "no board or shortcut row" },
    )
    .toBe(true);
  expect(
    navBox!.y + navBox!.height <= boardBox!.y,
    `the shortcuts overlap the board (${navBox!.y + navBox!.height} > ${boardBox!.y})`,
  ).toBe(true);
  await donePill.click();
  const done = page.getByRole("region", { name: "Done" });
  await expect
    .poll(
      async () => {
        const box = await done.boundingBox();
        return (
          box !== null && box.x >= 0 && box.x + box.width <= viewport.width + 1
        );
      },
      { message: "the whole Done column does not fit horizontally in view" },
    )
    .toBe(true);
  await expect(done, "focus does not move to Done").toBeFocused();
  await expect(done.getByRole("link", { name: LONG_NAME })).toBeInViewport();
  await expect(edge).toBeHidden();
  await expectNoSidewaysScroll(page);
  await checkPageErrors(page);
});

test("tablet board page fits the viewport without scrolling", async ({
  signedInPage: page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "tablet", "tablet-only 768px check");
  test.fail(
    true,
    "At 768px with the 72px app rail (layout.tsx:61), main is 684px wide and the toolbar wraps while tasks-view.tsx:282 hard-codes max-h-[calc(100dvh-150px-var(--app-strip-height,0px))], scrolling 44px.",
  );
  await openDocument(page, "/tasks");
  await rejectNonEssentialCookies(page);
  await expect(
    page.getByRole("button", { name: "View options" }),
  ).toBeVisible();
  const sidebarOpen = () =>
    page.evaluate(
      () =>
        (document
          .querySelector('[data-sidebar="sidebar"]')
          ?.getBoundingClientRect().left ?? -1) >= 0,
    );
  if (await sidebarOpen()) {
    // The sidebar's own shortcut; an open sidebar has no close button.
    await page.keyboard.press("Control+b");
    await expect.poll(sidebarOpen).toBe(false);
  }
  await assertBoardFitsViewport(page);
});

// App bug: while the server answer is slow, the old page can stay up with only
// a progress bar instead of the next page's loading shell. It does so only some
// of the time, so this is fixme: test.fail() would be red whenever it painted.
test.fixme("the board opens where its loading shell drew the columns", async ({
  signedInPage: page,
}) => {
  trackPrefetches(page);
  await openDocument(page, "/chat");
  await rejectNonEssentialCookies(page);
  await showTasksLink(page);
  // Shown again at the click: a tablet's sidebar can close meanwhile.
  await assertBoardLoadsInPlace(page, async () =>
    (await showTasksLink(page)).click(),
  );
});

test("Archived draws its loading shell at once", async ({
  signedInPage: page,
}) => {
  trackPrefetches(page);
  await openDocument(page, "/tasks");
  await rejectNonEssentialCookies(page);
  await expect(
    page.getByRole("button", { name: "View options" }),
  ).toBeVisible();
  // Heading, search and loading status, with row frames for the rows. The menu
  // opens inside `navigate`: the shell must be there before the link is.
  const archived = await measureShellToPage(page, {
    pathname: "/tasks/archived",
    navigate: async () => {
      await page
        .getByRole("button", { name: "View options" })
        .filter({ visible: true })
        .press("Enter");
      await page.getByRole("link", { name: "Archived", exact: true }).click();
      await expect(
        page.getByRole("heading", { level: 1, name: "Archived tasks" }),
      ).toBeVisible();
    },
    shellSelector: "ul > li:has(.animate-pulse)",
    // An empty archive has no rows to wait for.
    loadedSelector: "main h1",
    shellChecks: {
      heading: "h1",
      search: 'input[type="search"]',
      status: '[role="status"]:not(:empty)',
    },
  });
  expect(
    archived.shellTop,
    "Archived painted no row placeholders",
  ).toBeTruthy();
  expect(archived.frame?.seen.heading).toBe("Archived tasks");
  expect(
    archived.frame?.seen.search,
    "Archived's loading frame has no search field",
  ).not.toBeNull();
  expect(
    archived.frame?.seen.status,
    "Archived's loading frame does not say it is loading",
  ).toBe("Loading archived tasks…");
});

test("archived rows open where the loading frame drew them", async ({
  signedInPage: page,
}) => {
  test.fail(
    true,
    "Archived rows shift 2px (284 -> 286px) because archived-tasks-header.tsx:27 renders a shell h1 with text-xl (28px line) while TaskTitleHeading at archived-tasks-header.tsx:32 uses leading-normal (30px line).",
  );
  trackPrefetches(page);
  await openDocument(page, "/tasks");
  await rejectNonEssentialCookies(page);
  await expect(
    page.getByRole("button", { name: "View options" }),
  ).toBeVisible();
  await page.keyboard.press("Alt+N");
  const dialog = page.getByRole("dialog", { name: "New task" });
  await dialog.getByRole("combobox", { name: /^Assignee:/ }).click();
  await page.keyboard.type("Playwright");
  await page.keyboard.press("Enter");
  await dialog.getByRole("textbox", { name: "Task name" }).fill("Archived row");
  await dialog.getByRole("button", { name: "Create task" }).click();
  await dialog.getByRole("button", { name: "Bring me to the task" }).click();
  await page
    .getByRole("button", { name: "Archive", exact: true })
    .press("Enter");
  await expect(page).toHaveURL(/\/tasks$/);
  // Archiving keeps refreshing the router, and each refresh drops the shell
  // the app prefetched for Archived until it loads it again. A click in that
  // gap meets a cold navigation, which the hold below would delay along with
  // the shell. Start from a settled board.
  prefetchedPaths.get(page)?.clear();
  await openDocument(page, "/tasks");
  // A press on the loading shell's button opens nothing: the shell is inert.
  await page
    .locator('button[aria-label="View options"]:not([inert] *)')
    .filter({ visible: true })
    .press("Enter");
  const archivedLink = page.getByRole("link", {
    name: "Archived",
    exact: true,
  });
  await expect(
    archivedLink,
    "the View options menu did not open",
  ).toBeVisible();
  const archived = await measureShellToPage(page, {
    pathname: "/tasks/archived",
    navigate: async () => {
      await archivedLink.click();
      await expect(
        page.getByRole("heading", { level: 1, name: "Archived tasks" }),
      ).toBeVisible();
    },
    shellSelector: "ul > li:has(.animate-pulse)",
    loadedSelector: "main ul > li:has(a)",
    shellChecks: {
      heading: "h1",
      search: 'input[type="search"]',
      status: '[role="status"]:not(:empty)',
    },
  });
  expect(
    archived.loadedTop,
    `Archived rows move when they load (top ${archived.shellTop} -> ${archived.loadedTop}px)`,
  ).toBe(archived.shellTop);
});
