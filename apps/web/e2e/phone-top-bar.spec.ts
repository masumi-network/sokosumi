import { expect, type Page } from "@playwright/test";

import {
  coreUrl,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";

/**
 * The phone's top bar, in German with a long Organization name: the Workspace
 * switcher on the five tabs, Back with the parent's name elsewhere, and the
 * controls at the end of the row whole at every phone width.
 */
const LONG_NAME =
  "Donaudampfschifffahrtsgesellschaft Süddeutschland Vertriebsorganisation";
const PERSONAL = "Persönlich";
const PROJECT = "Kommunikationsstrategie Frühjahr";
const TABS = ["/chat", "/tasks", "/chat/rooms", "/projects", "/you"];
const PHONE_WIDTHS = [320, 375, 390];

test.use({ ...touchBelowDesktop, locale: "de-DE" });
test.use({ owner: { organization: true } });

const bar = (page: Page) => page.getByRole("banner");
// Visible only: a streamed header is in the document twice for a moment.
const leading = (page: Page) =>
  page.getByTestId("header-leading").filter({ visible: true });
const switcher = (page: Page) => leading(page).getByRole("button");
const projectFilter = (page: Page) =>
  page.getByTestId("project-scope-sidebar-chip").filter({ visible: true });
const newTaskButtons = (page: Page) =>
  page
    .getByRole("button", { name: /^(Neue Aufgabe|Aufgabe erstellen)/ })
    .filter({ visible: true });

/** Every control of the row is whole, once the row has streamed in. */
async function expectRowFits(page: Page, why: string) {
  await expect(() => rowFits(page, why)).toPass({ timeout: 10_000 });
}

/** On screen, tappable, over no other. */
async function rowFits(page: Page, why: string) {
  await expectNoSidewaysScroll(page);
  const boxes = await bar(page)
    .locator("a, button")
    .evaluateAll((controls) =>
      controls
        .filter((control) => control.getClientRects().length > 0)
        .map((control) => {
          const { left, right, height } = control.getBoundingClientRect();
          return { left, right, height };
        })
        .toSorted((a, b) => a.left - b.left),
    );
  expect(boxes.length, why).toBeGreaterThanOrEqual(3);
  let end = 0;
  for (const { left, right, height } of boxes) {
    expect(left, `${why}: controls overlap`).toBeGreaterThanOrEqual(end - 0.5);
    expect(right - left, `${why}: too narrow`).toBeGreaterThanOrEqual(40);
    expect(height, `${why}: too low`).toBeGreaterThanOrEqual(40);
    end = right;
  }
  expect(end, `${why}: off screen`).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
}

for (const workspace of [LONG_NAME, PERSONAL]) {
  test(`the phone top bar fits in the workspace ${workspace}`, async ({
    signedInPage: page,
    baseURL,
    seeded,
  }, testInfo) => {
    test.setTimeout(180_000);
    const post = async (path: string, data: object) => {
      const response = await page.request.post(
        new URL(path, coreUrl(baseURL)).href,
        { data, headers: { Origin: baseURL! } },
      );
      expect(response.ok(), `${path}: ${await response.text()}`).toBe(true);
      return response.json();
    };
    await post("/auth/organization/update", {
      organizationId: seeded.organizationId,
      data: { name: LONG_NAME },
    });
    if (workspace === PERSONAL)
      await post("/auth/organization/set-active", { organizationId: null });
    const projectId: string = (await post("/v1/projects", { name: PROJECT }))
      .data.id;

    if (testInfo.project.name !== "phone") {
      // From 768px the sidebar has the switcher and pages have their own Back.
      for (const path of ["/tasks", `/projects/${projectId}`]) {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(leading(page)).toBeHidden();
        await expect(projectFilter(page)).toBeHidden();
      }
      return;
    }

    for (const width of PHONE_WIDTHS) {
      await page.setViewportSize({ width, height: 812 });
      const at = (path: string) => `${path} at ${width}px`;

      for (const path of TABS) {
        await page.goto(path);
        await expect(switcher(page), at(path)).toHaveAccessibleName(workspace);
        await expect(leading(page).getByRole("link")).toHaveCount(0);
        await expect(newTaskButtons(page), at(path)).toHaveCount(1);
        await expect(projectFilter(page), at(path)).toBeVisible({
          visible: path === "/tasks",
        });
        await expectRowFits(page, at(path));
      }

      for (const [path, parent, filtered] of [
        [`/tasks?projectId=${projectId}`, null, true],
        [`/social?projectId=${projectId}`, "Menü", true],
        ["/contacts", "Menü", false],
        [`/projects/${projectId}`, "Projekte", false],
        [`/projects/${projectId}/memory`, "Übersicht", false],
        ["/tasks/archived", "Aufgaben", false],
      ] as const) {
        await page.goto(path);
        if (parent) {
          const back = leading(page).getByRole("link");
          await expect(back, at(path)).toHaveText(parent);
          // Whole, not shortened: these names fit at every width.
          expect(
            await back
              .locator("span")
              .evaluate((name) => name.scrollWidth <= name.clientWidth),
            `${at(path)}: Back is cut off`,
          ).toBe(true);
        }
        await expect(projectFilter(page), at(path)).toBeVisible({
          visible: filtered,
        });
        await expect(
          page.getByRole("heading", { level: 1 }).filter({ visible: true }),
          at(path),
        ).toHaveCount(1);
        await expectRowFits(page, at(path));
      }
    }

    // Menu's links keep the project picked on Tasks, so Menu shows it. The
    // narrowest phones have no ×: the sheet's All projects clears it there.
    await page.setViewportSize({ width: 320, height: 812 });
    const menu = page.getByTestId("you-page");
    const scopedLinks = menu.locator(`a[href*="projectId=${projectId}"]`);
    await page.goto(`/tasks?projectId=${projectId}`);
    await expect(projectFilter(page)).toHaveAccessibleName(
      `Projekt: ${PROJECT}`,
    );
    await page
      .getByRole("navigation", { name: "Hauptnavigation" })
      .getByRole("link", { name: "Menü" })
      .click();
    await expect(page).toHaveURL(/\/you$/);
    const scopedRows = ["task-manager", "calendar", "social", "drive"];
    for (const row of scopedRows)
      await expect(menu.getByTestId(`you-${row}`)).toHaveAttribute(
        "href",
        new RegExp(`projectId=${projectId}`),
      );
    await expect(projectFilter(page)).toBeVisible();
    await expect(page.getByTestId("project-scope-chip-clear")).toBeHidden();
    await expectRowFits(page, "/you with a project at 320px");
    await projectFilter(page).click();
    await page
      .getByRole("dialog")
      .getByRole("option", { name: "Alle Projekte" })
      .click();
    await expect(scopedLinks).toHaveCount(0);
    for (const row of scopedRows)
      await expect(menu.getByTestId(`you-${row}`)).not.toHaveAttribute(
        "href",
        /projectId/,
      );
    await expect(projectFilter(page)).toBeHidden();

    // Tasks hides the bar's New task button; its shortcut still works.
    await page.goto("/tasks");
    await expect(newTaskButtons(page)).toHaveCount(1);
    // Pressed again until React has attached the listener.
    await expect(async () => {
      await page.keyboard.press("Alt+KeyN");
      await expect(page.getByRole("dialog")).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 15_000 });

    // A tap on the switcher lists the workspaces; picking one switches.
    const other = workspace === PERSONAL ? LONG_NAME : PERSONAL;
    await page.goto("/you");
    await switcher(page).click();
    await page.getByRole("menuitem", { name: new RegExp(`^${other}`) }).click();
    await expect(switcher(page)).toHaveAccessibleName(other);
  });
}
