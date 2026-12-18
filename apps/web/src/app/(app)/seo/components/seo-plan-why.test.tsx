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

it("shows what the audit found and every focus area with its number of actions", async () => {
  const user = userEvent.setup();
  const onOpenTab = vi.fn();
  const onOpenLever = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SeoPlanWhy
        message={message}
        actionsByLever={{
          foundations: 0,
          content: 7,
          internal_links: 0,
          authority: 1,
          measurement: 0,
        }}
        onOpenTab={onOpenTab}
        onOpenLever={onOpenLever}
      />
    </NextIntlClientProvider>,
  );
  const block = within(screen.getByTestId("seo-plan-why"));
  // In view without a click: the signals and the focus areas are one block.
  expect(block.getByText("6 of 251 keywords rank")).toBeVisible();
  // Backlinks have no tab of their own: the signal shows, with no link.
  expect(block.getByText("110 sites link here")).toBeVisible();
  await user.click(block.getByRole("button", { name: "Keywords" }));
  expect(onOpenTab).toHaveBeenCalledExactlyOnceWith("keywords");

  // 3 plan steps and 4 more actions.
  expect(
    block.getByRole("button", { name: /Content.*7 actions/ }),
  ).toBeVisible();
  await user.click(
    block.getByRole("button", { name: /Authority.*on hold · 1 action/ }),
  );
  expect(onOpenLever).toHaveBeenLastCalledWith("authority");
  // A focus area the plan does not name is listed too, and opens its actions.
  await user.click(
    block.getByRole("button", { name: /Internal links.*no open actions/ }),
  );
  expect(onOpenLever).toHaveBeenLastCalledWith("internal_links");
});
