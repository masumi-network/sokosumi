import type { Company } from "@sokosumi/core-client";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import messages from "../../../../../messages/en.json";
import { HolidaysPanel } from "./holidays-panel";

vi.mock("../use-company", () => ({
  useCompany: (data: Company) => ({ data }),
  useCompanyWrite: () => ({ run: vi.fn(), busy: false }),
}));
vi.mock("./company-page", () => ({
  CompanyPage: ({ actions, children }: Record<string, React.ReactNode>) => (
    <>
      {actions}
      {children}
    </>
  ),
}));
vi.mock("./leave-meetings", () => ({
  LeaveMeetings: () => <p>Your meetings</p>,
}));

function person(userId: string): Company["people"][number] {
  return {
    id: null,
    name: userId,
    roleTitle: null,
    startDate: null,
    employmentType: null,
    location: null,
    userId,
    managerId: null,
    notes: null,
    allowanceDays: null,
    image: null,
    remainingDays: null,
    holidayDaysTaken: 0,
  };
}

function company(overrides: Partial<Company>): Company {
  return {
    access: { role: "member", manage: false, compensation: false },
    profile: { profile: null, source: "none" },
    people: [],
    leave: [],
    rounds: [],
    committedUsd: null,
    fundraisingEnabled: false,
    rooms: [],
    generatedAt: new Date("2026-12-07T09:00:00.000Z"),
    ...overrides,
  };
}

function openDialog(...people: string[]) {
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <HolidaysPanel
        company={company({ people: people.map(person) })}
        viewerUserId="me"
      />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Record days away" }));
}

describe("Record days away", () => {
  it("opens on yourself and shows your meetings", () => {
    openDialog("ana", "me");
    expect(screen.getAllByRole("combobox")[0]).toHaveTextContent("me");
    expect(screen.getByText("Your meetings")).toBeInTheDocument();
  });

  it("shows no meetings for someone else", () => {
    openDialog("ana");
    expect(screen.getAllByRole("combobox")[0]).toHaveTextContent("ana");
    expect(screen.queryByText("Your meetings")).not.toBeInTheDocument();
  });
});
