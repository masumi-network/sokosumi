import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";
import en from "../../../../../messages/en.json";
import type { SeoPlanMessageModel } from "./seo-plan-message-model";
import { SeoPlanWhy } from "./seo-plan-why";

const message = {
  insights: [
    { source: "keywords", fact: "6 of 251 keywords rank", implication: "" },
    { source: "backlinks", fact: "110 sites link here", implication: "" },
  ],
  levers: [
    {
      lever: "content",
      status: "in_plan",
      why: "Guides answer the question late.",
      stepCount: 3,
      steps: [],
      allStepsDismissed: false,
    },
    {
      lever: "authority",
      status: "not_now",
      why: "Few sites link yet.",
      stepCount: 0,
      steps: [],
      allStepsDismissed: false,
    },
  ],
} as unknown as SeoPlanMessageModel;

it("opens the tab behind a signal and the actions of a focus area", async () => {
  const user = userEvent.setup();
  const onOpenTab = vi.fn();
  const onOpenLever = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SeoPlanWhy
        message={message}
        fold
        onOpenTab={onOpenTab}
        onOpenLever={onOpenLever}
      />
    </NextIntlClientProvider>,
  );
  // Closed until asked for: the summary stays short.
  expect(screen.queryByText("6 of 251 keywords rank")).toBeNull();
  await user.click(
    screen.getByRole("button", { name: /What this is based on/ }),
  );
  const fold = within(screen.getByTestId("seo-plan-why"));

  await user.click(fold.getByRole("button", { name: "Keywords" }));
  expect(onOpenTab).toHaveBeenCalledExactlyOnceWith("keywords");
  // Backlinks have no tab of their own: the signal shows, with no link.
  expect(fold.getByText("110 sites link here")).toBeVisible();
  expect(fold.getAllByRole("button")).toHaveLength(4);

  await user.click(fold.getByRole("button", { name: /Authority.*on hold/ }));
  expect(onOpenLever).toHaveBeenCalledExactlyOnceWith("authority");
});

it("shows the block without a fold on the Agent tab", () => {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SeoPlanWhy message={message} onOpenTab={vi.fn()} onOpenLever={vi.fn()} />
    </NextIntlClientProvider>,
  );
  expect(screen.getByText("6 of 251 keywords rank")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /What this is based on/ }),
  ).toBeNull();
});
