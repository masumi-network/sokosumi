import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import english from "../../messages/en.json";
import { PageHeader } from "./page-header";
import { PageSearchField } from "./page-search-field";

// These pixel assertions assume 1rem = 16px. WebKit defaults to 13px on mini-dev.
beforeEach(() => {
  const { style } = document.documentElement;
  const previous = style.fontSize;
  style.fontSize = "16px";
  return () => {
    style.fontSize = previous;
  };
});

it("shows the shortcut according to the field's width, including beside a nonempty query", async () => {
  await page.viewport(1280, 720);
  render(
    <NextIntlClientProvider locale="en" messages={english} timeZone="UTC">
      <main>
        <div style={{ width: 160 }}>
          <PageSearchField
            placeholder="Projects"
            value=""
            onValueChange={() => {}}
          />
        </div>
        <div style={{ width: 320 }}>
          <PageSearchField
            placeholder="Tasks"
            value="Launch"
            onValueChange={() => {}}
          />
        </div>
      </main>
    </NextIntlClientProvider>,
  );
  const [narrow, wide] = document.querySelectorAll("kbd");
  expect(narrow.checkVisibility({ visibilityProperty: true })).toBe(false);
  expect(wide.checkVisibility({ visibilityProperty: true })).toBe(true);
  const clear = page
    .getByRole("button", { name: "Clear search" })
    .element()
    .getBoundingClientRect();
  expect(clear.width).toBeGreaterThan(0);
  expect(wide.getBoundingClientRect().right).toBeLessThanOrEqual(clear.left);
});

it("opens the header search from an icon, on its own row on a phone", async () => {
  render(
    <NextIntlClientProvider locale="en" messages={english} timeZone="UTC">
      <PageHeader
        title="Saved audits"
        actions={<button type="button">Create audit</button>}
        search={
          <PageSearchField
            inHeader
            placeholder="Search reports"
            value=""
            onValueChange={() => {}}
          />
        }
        menu={<button type="button">More</button>}
      />
    </NextIntlClientProvider>,
  );
  const field = page.getByRole("searchbox").element() as HTMLInputElement;
  const box = (name?: string) =>
    (name
      ? page.getByRole("button", { name }).element()
      : field
    ).getBoundingClientRect();
  for (const { width, closed, open } of [
    { width: 1280, closed: 32, open: 256 },
    { width: 390, closed: 40, open: 390 },
  ]) {
    await page.viewport(width, 300);
    field.blur();
    await expect.poll(() => box().width).toBeCloseTo(closed, 0);
    expect(box().height).toBe(closed);
    expect(box().left).toBeGreaterThanOrEqual(box("Create audit").right);
    expect(box("More").left).toBeGreaterThanOrEqual(box().right);

    field.focus();
    await expect.poll(() => box().width).toBeCloseTo(open, 0);
    if (width === 390) {
      expect(box().top).toBeGreaterThanOrEqual(box("More").bottom);
    } else {
      expect(box("More").left).toBeGreaterThanOrEqual(box().right);
    }
  }
});
