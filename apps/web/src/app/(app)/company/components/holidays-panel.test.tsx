import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const service = vi.hoisted(() => ({
  addLeave: vi.fn(),
  removeLeave: vi.fn(),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/services/company.client", () => ({ companyService: service }));
vi.mock("sonner", () => ({ toast }));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ dateTime: () => "date" }),
}));
vi.mock("../use-company", () => ({
  useCompany: () => ({ data: undefined }),
  useCompanyWrite: () => ({
    run: <T,>(write: () => Promise<T>) => write(),
    busy: false,
  }),
}));

import { HolidaysPanel } from "./holidays-panel";

function company(manage: boolean) {
  return {
    access: { role: manage ? "admin" : "member", manage, compensation: false },
    people: [
      {
        id: "a",
        userId: "ua",
        name: "Ada",
        allowanceDays: 25,
        holidayDaysTaken: 0,
      },
      {
        id: null,
        userId: "ub",
        name: "Bob",
        allowanceDays: null,
        holidayDaysTaken: 0,
      },
      {
        id: "c",
        userId: null,
        name: "Cy",
        allowanceDays: null,
        holidayDaysTaken: 0,
      },
    ],
    leave: [
      {
        id: "l1",
        personId: "c",
        from: "2026-12-24",
        to: "2026-12-24",
        kind: "SICK",
        note: null,
        days: 1,
      },
    ],
  } as never;
}

async function openEveryone() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "addLeave" }));
  await user.click(screen.getByRole("combobox", { name: "fields.person" }));
  return user;
}

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  Element.prototype.scrollIntoView = vi.fn();
  service.addLeave.mockImplementation(async () => ({
    id: `new-${service.addLeave.mock.calls.length}`,
  }));
});

describe("HolidaysPanel company closure", () => {
  it("records the closure for everyone free, skips who is away, and undoes", async () => {
    render(<HolidaysPanel company={company(true)} />);
    const user = await openEveryone();
    await user.click(screen.getByRole("option", { name: "closure.everyone" }));
    const [from, to] = screen.getAllByDisplayValue(/\d{4}-\d{2}-\d{2}/);
    await user.clear(from);
    await user.type(from, "2026-12-24");
    await user.clear(to);
    await user.type(to, "2026-12-31");
    expect(screen.getByText("closure.hint")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "add" }));

    expect(service.addLeave).toHaveBeenCalledTimes(2);
    expect(service.addLeave).toHaveBeenCalledWith(
      expect.objectContaining({
        personId: "a",
        from: "2026-12-24",
        to: "2026-12-31",
      }),
    );
    expect(service.addLeave).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "ub" }),
    );
    const [, options] = toast.success.mock.calls[0];
    expect(options.duration).toBe(15_000);
    options.action.onClick();
    await vi.waitFor(() =>
      expect(service.removeLeave).toHaveBeenCalledTimes(2),
    );
  });

  it("lists one closure's rows by name under the newest dates", () => {
    const base = company(true) as unknown as {
      leave: Record<string, unknown>[];
    };
    const row = (id: string, personId: string, from: string) => ({
      ...base.leave[0],
      id,
      personId,
      from,
      to: from,
    });
    base.leave = [
      row("l1", "c", "2026-12-24"),
      row("l2", "a", "2026-12-24"),
      row("l3", "c", "2026-12-01"),
    ];
    render(<HolidaysPanel company={base as never} />);
    const names = screen
      .getAllByRole("listitem")
      .map((item) => item.querySelector("span span span")?.textContent);
    expect(names).toEqual(["Ada", "Cy", "Cy"]);
  });

  it("offers Everyone only to those who manage the Company", async () => {
    render(<HolidaysPanel company={company(false)} />);
    await openEveryone();
    expect(
      screen.queryByRole("option", { name: "closure.everyone" }),
    ).toBeNull();
  });
});
