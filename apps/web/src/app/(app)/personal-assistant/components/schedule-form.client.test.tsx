import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import { ScheduleForm } from "./schedule-form.client";
import { focusScheduleForm } from "./schedule-form-focus";

const createMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("@/lib/actions/soko-bot/action", () => ({
  createSokoBotScheduleAction: (...args: unknown[]) => createMock(...args),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

async function openForm(
  timezone = "America/Los_Angeles",
  /** Rendered after the form, e.g. a control to move focus to. */
  after?: ReactNode,
) {
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider
      locale="en"
      messages={en}
      timeZone="UTC"
      formats={{
        dateTime: {
          dateTimeMedium: { dateStyle: "medium", timeStyle: "short" },
        },
      }}
    >
      <ScheduleForm timezone={timezone} />
      {after}
    </NextIntlClientProvider>,
  );
  await user.click(screen.getByRole("button", { name: "New schedule" }));
  return user;
}

/**
 * Presses and releases ArrowRight at once, then lets Radix move focus a tick
 * later. A release before that tick (scripted input, some assistive tech)
 * must still choose the radio that takes focus.
 */
async function pressArrowRight(user: ReturnType<typeof userEvent.setup>) {
  await user.keyboard("{ArrowRight}");
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe("ScheduleForm", () => {
  beforeEach(() => {
    createMock.mockReset();
    createMock.mockResolvedValue({ ok: true, value: { id: "s1" } });
  });

  it("offers plain repeats, no interval and no end", async () => {
    await openForm();
    const repeat = within(screen.getByRole("radiogroup", { name: "Repeat" }));
    expect(repeat.getAllByRole("radio").map((r) => r.textContent)).toEqual([
      "Daily",
      "Weekdays",
      "Weekly",
      "Monthly",
      "Custom",
    ]);
    expect(repeat.getByRole("radio", { name: "Weekdays" })).toBeChecked();
    expect(screen.queryByRole("radio", { name: "Every few days" })).toBeNull();
    expect(screen.queryByText("Ends")).toBeNull();
    expect(screen.queryByLabelText("Cron expression")).toBeNull();
  });

  it("takes one Tab stop for Repeat and moves the choice with the arrow keys", async () => {
    const user = await openForm();
    const group = screen.getByRole("radiogroup", { name: "Repeat" });
    // Radix's roving root takes Tab and hands it to the checked item.
    const stops = [group, ...within(group).getAllByRole("radio")].filter(
      (element) => element.tabIndex >= 0,
    );
    expect(stops).toHaveLength(1);
    const weekdays = screen.getByRole("radio", { name: "Weekdays" });

    act(() => weekdays.focus());
    await pressArrowRight(user);
    const weekly = screen.getByRole("radio", { name: "Weekly" });
    expect(weekly).toHaveFocus();
    expect(weekly).toBeChecked();
    expect(screen.getByRole("group", { name: "On" })).toBeTruthy();
  });

  it("keeps Repeat's choice when a press on another chip is cancelled", async () => {
    const user = await openForm();
    const weekly = screen.getByRole("radio", { name: "Weekly" });
    // Press on Weekly, slide off and release elsewhere: no click (WCAG 2.5.2).
    await user.pointer([
      { keys: "[MouseLeft>]", target: weekly },
      { target: screen.getByLabelText("Name") },
      { keys: "[/MouseLeft]" },
    ]);
    expect(screen.getByRole("radio", { name: "Weekdays" })).toBeChecked();
    expect(weekly).not.toBeChecked();

    await user.click(weekly);
    expect(weekly).toBeChecked();
  });

  it("keeps Repeat's choice when focus alone lands on another chip", async () => {
    const user = await openForm();
    const weekly = screen.getByRole("radio", { name: "Weekly" });
    act(() => weekly.focus());
    expect(weekly).toHaveFocus();
    expect(screen.getByRole("radio", { name: "Weekdays" })).toBeChecked();
    expect(weekly).not.toBeChecked();

    // Space still chooses the focused chip.
    await user.keyboard(" ");
    expect(weekly).toBeChecked();
  });

  it("leaves no choice behind after a modified arrow on Repeat", async () => {
    const user = await openForm();
    const weekdays = screen.getByRole("radio", { name: "Weekdays" });
    act(() => weekdays.focus());
    // Radix moves focus only for a plain arrow; a chord does nothing.
    await user.keyboard("{Control>}{ArrowRight}{/Control}");
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(weekdays).toHaveFocus();
    const monthly = screen.getByRole("radio", { name: "Monthly" });
    act(() => monthly.focus());
    expect(weekdays).toBeChecked();
    expect(monthly).not.toBeChecked();
  });

  it("keeps Repeat's choice when a cancelled press comes while an arrow is held elsewhere", async () => {
    const user = await openForm();
    const name = screen.getByLabelText("Name");
    const weekly = screen.getByRole("radio", { name: "Weekly" });
    act(() => name.focus());
    await user.keyboard("{ArrowRight>}");
    await user.pointer([
      { keys: "[MouseLeft>]", target: weekly },
      { target: name },
      { keys: "[/MouseLeft]" },
    ]);
    await user.keyboard("{/ArrowRight}");
    expect(screen.getByRole("radio", { name: "Weekdays" })).toBeChecked();
    expect(weekly).not.toBeChecked();
  });

  it("names the At group around time and timezone", async () => {
    await openForm();
    const at = within(screen.getByRole("group", { name: "At" }));
    expect(at.getByRole("button", { name: /^Time / })).toBeTruthy();
    expect(at.getByRole("button", { name: /^Timezone / })).toBeTruthy();
  });

  it("moves focus to Name on open and back to New schedule on Cancel", async () => {
    const user = await openForm();
    expect(screen.getByLabelText("Name")).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "New schedule" })).toHaveFocus();
  });

  it("returns focus to New schedule once the schedule is created", async () => {
    const user = await openForm();
    await user.type(screen.getByLabelText("Name"), "Friday check-in");
    await user.type(screen.getByLabelText("Prompt"), "Sum up my week");
    await user.click(screen.getByRole("button", { name: "Create schedule" }));

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "New schedule" }),
      ).toHaveFocus(),
    );
  });

  it("leaves focus where the user moved it while the schedule saved", async () => {
    let save: (value: unknown) => void = () => {};
    createMock.mockReturnValueOnce(
      new Promise((resolve) => {
        save = resolve;
      }),
    );
    const user = await openForm(
      undefined,
      <button type="button">Elsewhere</button>,
    );
    await user.type(screen.getByLabelText("Name"), "Friday check-in");
    await user.type(screen.getByLabelText("Prompt"), "Sum up my week");
    await user.click(screen.getByRole("button", { name: "Create schedule" }));
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();

    await act(async () => save({ ok: true, value: { id: "s1" } }));

    expect(screen.getByRole("button", { name: "New schedule" })).toBeTruthy();
    expect(elsewhere).toHaveFocus();
  });

  it("gives a deleted row's focus to Name while the form is open", async () => {
    const user = await openForm(
      undefined,
      <button type="button">Elsewhere</button>,
    );
    await user.click(screen.getByRole("button", { name: "Elsewhere" }));

    expect(focusScheduleForm()).toBe(true);
    expect(screen.getByLabelText("Name")).toHaveFocus();
  });

  it("names the time and timezone chips with their visible values", async () => {
    await openForm();
    expect(screen.getByRole("button", { name: "Time 09:00" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Timezone America/Los_Angeles" }),
    ).toBeTruthy();
  });

  it("shows the next run in the bot's timezone", async () => {
    await openForm();
    expect(screen.getByText(/^Next: .*\(America\/Los Angeles\)$/)).toBeTruthy();
  });

  it("saves a weekly Friday schedule as cron in the bot's timezone", async () => {
    const user = await openForm();
    await user.type(screen.getByLabelText("Name"), "Friday check-in");
    await user.click(screen.getByRole("radio", { name: "Weekly" }));
    for (const day of [
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
      "Sunday",
    ]) {
      const chip = screen.getByRole("button", { name: day });
      const want = day === "Friday";
      if ((chip.getAttribute("aria-pressed") === "true") !== want) {
        await user.click(chip);
      }
    }
    await user.type(screen.getByLabelText("Prompt"), "Sum up my week");
    await user.click(screen.getByRole("button", { name: "Create schedule" }));

    expect(createMock).toHaveBeenCalledWith({
      botId: undefined,
      input: {
        name: "Friday check-in",
        cronExpression: "0 9 * * 5",
        timezone: "America/Los_Angeles",
        prompt: "Sum up my week",
      },
    });
  });

  it("refuses an invalid custom cron before calling Core", async () => {
    const user = await openForm();
    await user.click(screen.getByRole("radio", { name: "Custom" }));
    await user.type(screen.getByLabelText("Cron"), "every friday 4pm");

    expect(screen.getByText("That cron expression isn't valid.")).toBeTruthy();
    expect(screen.getByText("No upcoming runs")).toBeTruthy();
    const submit = screen.getByRole("button", { name: "Create schedule" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    expect(createMock).not.toHaveBeenCalled();
  });
});
