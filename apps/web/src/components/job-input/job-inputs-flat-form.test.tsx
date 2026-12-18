import { InputType } from "@sokosumi/masumi/types";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import { JobInputsFlatForm } from "./job-inputs-flat-form";

describe("JobInputsFlatForm", () => {
  it("submits entered field values without stripping them during isSubmitting", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async (_values: Record<string, unknown>) => {
      await Promise.resolve();
    });

    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <JobInputsFlatForm
          flatInputs={[
            {
              id: "prompt",
              name: "Prompt",
              type: InputType.TEXT,
            },
          ]}
          customOnSubmit={onSubmit}
          customRenderFooter={({ isSubmitting }) => (
            <button type="submit" disabled={isSubmitting}>
              Submit
            </button>
          )}
          customIsSubmitting={false}
          customIsActive={true}
        />
      </NextIntlClientProvider>,
    );

    const input = screen.getByLabelText(/Prompt/);
    await user.type(input, "hello world");
    await user.click(screen.getByRole("button", { name: "Submit" }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit.mock.calls[0]?.[0]).toEqual({ prompt: "hello world" });
  });
});
