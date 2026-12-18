import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { SkipToContentLink } from "./skip-to-content-link.client";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

it("is the first Tab stop and moves focus into main", async () => {
  const user = userEvent.setup();
  render(
    <>
      <SkipToContentLink targetId="app-main" />
      <button type="button">Workspace</button>
      <main id="app-main">
        <h1>Agents</h1>
      </main>
      <button type="button">After main</button>
    </>,
  );

  await user.tab();
  const link = screen.getByRole("link", { name: "skipToContent" });
  expect(link).toHaveFocus();

  await user.keyboard("{Enter}");
  const main = screen.getByRole("main");
  expect(main).toHaveFocus();
  expect(window.location.hash).toBe("");

  // main takes focus only for the jump, so clicks inside it never focus it.
  await user.tab();
  expect(screen.getByRole("button", { name: "After main" })).toHaveFocus();
  expect(main).not.toHaveAttribute("tabindex");
});
