import { InputFieldSchemaType } from "@sokosumi/masumi/schemas";
import { InputType } from "@sokosumi/masumi/types";
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { JobInputsFormBuilder } from "@/components/job-input/job-inputs-form-builder";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({
    dateTime: () => "formatted-date",
  }),
}));

vi.mock("@/components/markdown", () => ({
  __esModule: true,
  default: ({ children }: { children: string }) => {
    return <div data-testid="markdown-mock">{children}</div>;
  },
}));

describe("DateInput", () => {
  it("shows the translated placeholder when no date is selected", async () => {
    const inputFields: InputFieldSchemaType[] = [
      {
        id: "start-date",
        type: InputType.DATE,
        name: "Start date",
        data: {},
        validations: null,
      },
    ];

    await act(async () =>
      render(
        <JobInputsFormBuilder
          inputFields={inputFields}
          onSubmit={vi.fn()}
          renderFooter={() => <button type="submit">Submit</button>}
        />,
      ),
    );

    const trigger = screen.getByRole("button", { name: "Start date *" });
    expect(trigger).toBeInTheDocument();
    expect(trigger).toHaveTextContent("pickDate");
  });

  it("formats a selected date with next-intl instead of the runtime locale", async () => {
    const inputFields: InputFieldSchemaType[] = [
      {
        id: "start-date",
        type: InputType.DATE,
        name: "Start date",
        data: {
          default: "2026-01-19",
        },
        validations: null,
      },
    ];

    await act(async () =>
      render(
        <JobInputsFormBuilder
          inputFields={inputFields}
          onSubmit={vi.fn()}
          renderFooter={() => <button type="submit">Submit</button>}
        />,
      ),
    );

    const trigger = screen.getByRole("button", { name: "Start date *" });
    expect(trigger).toBeInTheDocument();
    expect(trigger).toHaveTextContent("formatted-date");
  });
});
