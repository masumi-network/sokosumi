import { act, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import english from "../../../../messages/en.json";
import SocialButtons from "./social-buttons";

vi.mock("@/lib/auth/auth.client", () => ({
  authClient: { signIn: { passkey: vi.fn(), social: vi.fn() } },
}));
vi.mock("@/lib/auth/finish-auth.client", () => ({
  finishAuthInPlace: vi.fn(),
}));
vi.mock("@/hooks/effects/use-conditional-passkey-autofill", () => ({
  useConditionalPasskeyAutofill: vi.fn(),
}));

// The gaps are rem; WebKit's default root is under 16px.
beforeEach(() => {
  const { style } = document.documentElement;
  const previous = style.fontSize;
  style.fontSize = "16px";
  return () => {
    style.fontSize = previous;
  };
});

// The provider buttons are third-party and bring a spacer of their own.
it("sets every logo as close to its label as Passkey's key", async () => {
  // X and Claude suspend until Core's answer resolves.
  await act(async () => {
    render(
      <NextIntlClientProvider locale="en" messages={english} timeZone="UTC">
        <SocialButtons
          showPasskey
          offerClaudeSignIn
          socialProviders={Promise.resolve({ twitter: true, claude: true })}
        />
      </NextIntlClientProvider>,
    );
  });

  for (const name of ["Claude", "Google", "Microsoft", "X", "Passkey"]) {
    const button = page.getByRole("button", {
      name: `Continue with ${name}`,
      exact: true,
    });
    await expect.element(button).toBeVisible();
    const logo = button.element().querySelector("svg");
    const text = document
      .createTreeWalker(button.element(), NodeFilter.SHOW_TEXT)
      .nextNode();
    if (!logo || !text) throw new Error(`${name} lacks a logo or a label`);
    const label = document.createRange();
    label.selectNodeContents(text);
    expect(
      label.getBoundingClientRect().left - logo.getBoundingClientRect().right,
      `${name}: gap`,
    ).toBeCloseTo(8, 0);
  }
});
