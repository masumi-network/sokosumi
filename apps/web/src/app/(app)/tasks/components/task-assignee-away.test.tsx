import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { createFormats } from "@/i18n/time-format";
import en from "@/messages/en.json";
import { TaskAssigneeAway } from "./task-assignee-away";

function intl(children: ReactNode) {
  return (
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      formats={createFormats()}
      messages={{ App: { Tasks: { Away: en.App.Tasks.Away } } }}
    >
      {children}
    </NextIntlClientProvider>
  );
}

const AWAY = { from: "2026-12-08", to: "2026-12-12" };

describe("TaskAssigneeAway", () => {
  it("says until when the leave ends", () => {
    render(intl(<TaskAssigneeAway away={AWAY} />));
    expect(screen.getByText("Away until Dec 12")).toBeInTheDocument();
  });

  it("names the whole stretch when it covers the due date", () => {
    render(intl(<TaskAssigneeAway away={AWAY} overDue variant="row" />));
    // Exact spaces: Node's ICU puts thin spaces in a range and browsers do
    // not, so a formatted range would break hydration.
    expect(
      screen.getByText("Away Dec 8 – Dec 12, including the due date"),
    ).toBeInTheDocument();
  });

  it("names one day when the leave is a single day", () => {
    render(
      intl(
        <TaskAssigneeAway
          away={{ from: "2026-12-12", to: "2026-12-12" }}
          overDue
          variant="row"
        />,
      ),
    );
    expect(
      screen.getByText("Away Dec 12, including the due date"),
    ).toBeInTheDocument();
  });
});
