import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NewPasswordForm } from "./new-password-form";

const createCredentialAccountMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/components/auth/reauth-dialog", () => ({
  ReauthDialog: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" /> : null,
}));

vi.mock("@/lib/actions/auth/action", () => ({
  createCredentialAccount: (...args: unknown[]) =>
    createCredentialAccountMock(...args),
}));

async function submitPassword() {
  const user = userEvent.setup();
  render(<NewPasswordForm accounts={[]} />);
  await user.type(screen.getByLabelText("newPassword"), "Password-123456");
  await user.type(screen.getByLabelText("confirmPassword"), "Password-123456");
  await user.click(screen.getByRole("button", { name: "submit" }));
}

describe("NewPasswordForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("asks to sign in again when the session is too old", async () => {
    createCredentialAccountMock.mockResolvedValue({
      ok: false,
      error: { code: "SESSION_NOT_FRESH", message: "Session is not fresh" },
    });

    await submitPassword();

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows any other error", async () => {
    createCredentialAccountMock.mockResolvedValue({
      ok: false,
      error: { code: "PASSWORD_ALREADY_SET", message: "Password already set" },
    });

    await submitPassword();

    expect(toast.error).toHaveBeenCalledWith("Password already set");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
