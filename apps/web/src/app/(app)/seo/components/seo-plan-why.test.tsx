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

it("keeps both parts closed until asked for, then opens the tab behind a signal and a focus area's actions", async () => {
  const user = userEvent.setup();
  const onOpenTab = vi.fn();
  const onOpenLever = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <SeoPlanWhy
        message={message}
        onOpenTab={onOpenTab}
        onOpenLever={onOpenLever}
      />
    </NextIntlClientProvider>,
  );
  const block = within(screen.getByTestId("seo-plan-why"));
  // Closed until asked for: the first steps stay the first thing to read.
  expect(screen.queryByText("6 of 251 keywords rank")).toBeNull();
  expect(block.queryByRole("button", { name: /Authority/ })).toBeNull();

  await user.click(block.getByRole("button", { name: /What the audit found/ }));
  await user.click(block.getByRole("button", { name: "Keywords" }));
  expect(onOpenTab).toHaveBeenCalledExactlyOnceWith("keywords");
  // Backlinks have no tab of their own: the signal shows, with no link.
  expect(block.getByText("110 sites link here")).toBeVisible();

  await user.click(
    block.getByRole("button", { name: /More actions by focus area/ }),
  );
  await user.click(block.getByRole("button", { name: /Authority.*on hold/ }));
  expect(onOpenLever).toHaveBeenLastCalledWith("authority");
  // A focus area the plan does not name is listed too, and opens its actions.
  await user.click(
    block.getByRole("button", { name: /Internal links.*not in this plan/ }),
  );
  expect(onOpenLever).toHaveBeenLastCalledWith("internal_links");
});
