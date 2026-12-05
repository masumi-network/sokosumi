import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import TermsNotice from "./terms-notice";

vi.mock("next-intl", () => ({
  useTranslations: () => ({
    rich: (
      key: string,
      tags: Record<string, (chunks: ReactNode) => ReactNode>,
    ) => (
      <>
        {key} {tags.terms("Terms of Service")} {tags.privacy("Privacy Policy")}
      </>
    ),
  }),
}));

describe("TermsNotice", () => {
  it("links to the Terms of Service and the Privacy Policy", () => {
    render(<TermsNotice mode="signUp" />);

    expect(
      screen.getByRole("link", { name: "Terms of Service" }),
    ).toHaveAttribute("href", "https://www.sokosumi.com/terms-of-service");
    expect(
      screen.getByRole("link", { name: "Privacy Policy" }),
    ).toHaveAttribute("href", "https://www.sokosumi.com/privacy-policy");
  });
  it("keeps each link's name on one line", () => {
    render(<TermsNotice mode="signIn" />);
    for (const name of ["Terms of Service", "Privacy Policy"]) {
      expect(screen.getByRole("link", { name })).toHaveClass(
        "whitespace-nowrap",
      );
    }
  });
  it("says continuing, not creating an account, on Log in", () => {
    const { rerender } = render(<TermsNotice mode="signIn" />);
    expect(screen.getByText(/^signIn/)).toBeInTheDocument();
    rerender(<TermsNotice mode="signUp" />);
    expect(screen.getByText(/^text/)).toBeInTheDocument();
  });
  it("uses CMO's policies for a CMO OAuth request", () => {
    render(<TermsNotice mode="signUp" brand="cmo" />);
    expect(
      screen.getByRole("link", { name: "Terms of Service" }),
    ).toHaveAttribute("href", "https://www.cmo.xyz/terms");
    expect(
      screen.getByRole("link", { name: "Privacy Policy" }),
    ).toHaveAttribute("href", "https://www.cmo.xyz/privacy");
  });
});
