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
    // Screen readers jump straight to the form through the main landmark.
    const email = page.getByRole("main").getByTestId("auth-field-email");
    await expect(
      email,
      `${path} has no main landmark around the form`,
    ).toHaveCount(1);
    await expect(email).toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow, `${path} overflows by ${overflow}px`).toBe(0);
    expect(errors).toEqual([]);
  });
}
