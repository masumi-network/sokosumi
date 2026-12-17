import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import english from "../../messages/en.json";
import { PageSearchActions } from "./page-search-actions";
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

it("keeps search before its local action and wraps the group at the available page width", async () => {
  await page.viewport(1440, 300);
  render(
    <NextIntlClientProvider locale="en" messages={english} timeZone="UTC">
      <main>
        <div className="@container/page-toolbar flex flex-wrap items-center gap-3">
          <h1>Saved audits</h1>
          <PageSearchActions>
            <PageSearchField
              inHeader
              placeholder="Search reports"
              value=""
              onValueChange={() => {}}
            />
            <button type="button">Create audit</button>
          </PageSearchActions>
        </div>
      </main>
    </NextIntlClientProvider>,
  );
  const main = page.getByRole("main").element();
  for (const width of [1000, 636, 342]) {
    main.setAttribute("style", `width: ${width}px`);
    const title = page.getByRole("heading").element().getBoundingClientRect();
    const field = page.getByRole("searchbox").element().getBoundingClientRect();
    const action = page.getByRole("button").element().getBoundingClientRect();
    expect(action.x).toBeGreaterThanOrEqual(field.x + field.width);
    expect(action.x + action.width).toBeCloseTo(width, 0);
    expect(action.y + action.height / 2).toBeCloseTo(
      field.y + field.height / 2,
      0,
    );
    if (width === 1000) {
      expect(field.width).toBe(256);
      expect(field.height).toBe(32);
      expect(title.y + title.height / 2).toBeCloseTo(
        field.y + field.height / 2,
        0,
      );
    } else {
      expect(field.y).toBeGreaterThanOrEqual(title.y + title.height);
      expect(field.height).toBe(40);
    }
  }
});
