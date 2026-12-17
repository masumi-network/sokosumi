import { expect, test } from "@playwright/test";

test.use({ trace: "on-first-retry", screenshot: "on" });

for (const path of ["/signin", "/signup"]) {
  test(`${path} loads without overflow or console errors`, {
    tag: "@smoke",
  }, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });

    const response = await page.goto(path);
    expect(response?.ok(), `${path} status ${response?.status()}`).toBe(true);
    const email = page.getByRole("main").getByTestId("auth-field-email");
    await expect(email).toHaveCount(1);
    await expect(email).toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
    expect(errors).toEqual([]);
  });
}
