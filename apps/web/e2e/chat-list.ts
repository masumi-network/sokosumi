import { type Page, errors as playwrightErrors } from "playwright";

/** Bring the chat list into view: the Chats tab on a phone, the sidebar's Chats panel above. */
export async function showChatList(page: Page, name: string) {
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const catchUp = page.getByRole("link", { name: "Catch up" }).first();
  if (name === "phone") {
    // Right after sign-up the page may still hydrate and drop the first tap,
    // so a tap that times out is tried again; any other failure is not.
    let lastError: unknown;
    for (let tap = 0; tap < 3; tap++) {
      if (await catchUp.isVisible()) return;
      try {
        await nav.getByRole("link", { name: "Chats" }).click();
        await catchUp.waitFor({ timeout: 10_000 });
        return;
      } catch (error) {
        if (!(error instanceof playwrightErrors.TimeoutError)) throw error;
        lastError = error;
      }
    }
    throw lastError;
  }
  if (await catchUp.isVisible()) return;
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  if (await showSidebar.isVisible()) await showSidebar.click();
  // At 768 the sidebar can open on another panel; the rail's Chats shows the list.
  if (
    !(await catchUp.waitFor({ timeout: 2_000 }).then(
      () => true,
      () => false,
    ))
  ) {
    // On a tablet the rail's Chats closes a panel it already shows.
    const chatsRail = nav.getByRole("button", { name: /^Chats/ });
    if ((await chatsRail.getAttribute("aria-pressed")) !== "true") {
      await chatsRail.click();
    }
  }
  await catchUp.waitFor();
}
