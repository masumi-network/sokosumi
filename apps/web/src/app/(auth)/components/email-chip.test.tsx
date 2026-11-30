import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { EmailChip } from "./email-chip";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

const EMAIL = "ada.lovelace@example.com";

describe("EmailChip", () => {
  // Voice control users say what they see: the name starts with the address.
  it("goes back to change the address it shows", async () => {
    const onChange = vi.fn();
    render(<EmailChip email={EMAIL} onChange={onChange} />);

    const change = screen.getByRole("button", {
      name: `${EMAIL} changeEmail`,
    });
    await userEvent.setup().click(change);
    expect(onChange).toHaveBeenCalledOnce();
  });

  it("shows a cut-off address whole on hover", () => {
    render(<EmailChip email={EMAIL} onChange={vi.fn()} />);

    expect(screen.getByTitle(EMAIL)).toBeInTheDocument();
  });

  // A long address is cut in the middle: the name is cut, the domain stays.
  it("keeps the domain whole when the address is cut", () => {
    render(<EmailChip email={EMAIL} onChange={vi.fn()} />);

    expect(screen.getByText("ada.lovelace")).toHaveClass("overflow-hidden");
    expect(screen.getByText("@example.com")).toHaveClass("shrink-0");
  });

  it("stays put while the step is busy", () => {
    render(<EmailChip email={EMAIL} onChange={vi.fn()} disabled />);

    expect(
      screen.getByRole("button", { name: `${EMAIL} changeEmail` }),
    ).toBeDisabled();
  });

  it("shows an invitation's fixed address without a way to change it", () => {
    render(<EmailChip email={EMAIL} />);

    expect(screen.getByTestId("auth-email-chip")).toHaveTextContent(EMAIL);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
