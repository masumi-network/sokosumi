import { expect, type Page } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A user opens Connections through the app's own navigation, searches the
 * service catalog, and confirms the agent section (Sokosumi MCP / CLI). The
 * moved Connected apps section is reached via `/connections?tab=connected-apps`
 * redirect to `/account#sign-in-apps`, loads into its empty state with its
 * status region, and its Set up MCP button navigates back to Connections'
 * agent section. Connects no account.
 */
test.use(touchBelowDesktop);

async function openConnections(page: Page, size: string) {
  if (size === "phone") {
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Menu" })
      .click();
    await expect(page).toHaveURL(/\/you$/);
    await page
      .getByRole("navigation", { name: "Menu" })
      .getByRole("link", { name: "Connections", exact: true })
      .click();
  } else {
    // The tablet collapses the sidebar; the desktop keeps it open.
    if (size === "tablet") {
      await page.getByRole("button", { name: "Show sidebar" }).click();
    }
    await page.getByRole("button", { name: /^Open account summary/ }).click();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page
      .getByRole("button", { name: "Connections", exact: true })
      .click();
  }
  await expect(page).toHaveURL(/\/connections$/);
}

test("a user reads Connections and the moved Connected apps section", async ({
  signedInPage: page,
}, testInfo) => {
  test.setTimeout(90_000);
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);

  await page.goto("/");
  await rejectNonEssentialCookies(page);
  await expect(page).toHaveURL(/\/chat$/);

  await openConnections(page, size);
  await expect(
    page.getByRole("heading", { name: "Connections", level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: "Connect a service to Sokosumi",
      level: 2,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: "Connect your agent to Sokosumi",
      level: 2,
    }),
  ).toBeVisible();

  const search = page.getByRole("searchbox", { name: "Search connections" });
  // A new user has no personal assistant yet, and GitHub connects to one, so the
  // GitHub card offers that setup in place of Connect.
  const setUpForGitHub = page
    .locator("#connection-github")
    .getByRole("link", { name: "Set up assistant" });
  await search.fill("no-such-connection-xyz");
  await expect(page.getByText("No connections match.")).toBeVisible();
  await expect(setUpForGitHub).toHaveCount(0);
  await search.fill("github");
  await expect(setUpForGitHub).toBeVisible();
  await search.fill("");
  await expectNoSidewaysScroll(page);

  // Connected apps moved from Connections to Account; the old tab query redirects.
  await page.goto("/connections?tab=connected-apps");
  await expect(page).toHaveURL(/\/account#sign-in-apps$/);
  // While React streams the page, a hidden copy of the section exists too.
  const section = page.locator("#sign-in-apps").filter({ visible: true });
  await expect(section.getByTestId("account-sign-in")).toBeVisible();
  await expect(section.getByText("No connected apps yet")).toBeVisible();
  await expect(section.getByRole("status")).toHaveText("Connected apps loaded");
  await expectNoSidewaysScroll(page);

  // Set up MCP returns to Connections' agent section; opening the drawer shows
  // the MCP server URL.
  await section.getByRole("button", { name: "Set up MCP" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/connections#connections-agent-title$/);
  await expect(
    page.getByRole("heading", {
      name: "Connect your agent to Sokosumi",
      level: 2,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Set up", exact: true }).click();
  const mcpDrawer = page.getByRole("dialog", { name: "Sokosumi MCP" });
  await expect(mcpDrawer).toBeVisible();
  await expect(mcpDrawer.getByText("MCP server URL")).toBeVisible();
  await expectNoSidewaysScroll(page);

  expect(errors).toEqual([]);
});
