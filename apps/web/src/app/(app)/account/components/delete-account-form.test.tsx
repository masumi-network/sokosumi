import type { Account } from "@sokosumi/utils";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FlashToast } from "@/components/flash-toast.client";

import { DeleteAccountForm } from "./delete-account-form";

const deleteUserMock = vi.fn();
const releasePushDeviceMock = vi.fn();
const mockRouterPush = vi.fn();
const mockRouterRefresh = vi.fn();

const translations: Record<string, string> = {
  "App.Account.Delete.title": "Delete account",
  "App.Account.Delete.description": "Permanently delete your account",
  "App.Account.Delete.button": "Delete account",
  "App.Account.Delete.confirmTitle": "Are you sure?",
  "App.Account.Delete.confirmDescription": "This cannot be undone.",
  "App.Account.Delete.currentPassword": "Current password",
  "App.Account.Delete.confirm": "Yes, delete my account",
  "App.Account.Delete.success": "Account deleted successfully",
  "App.Account.Delete.error": "Failed to delete account",
  "App.Account.Delete.blockersTitle":
    "You cannot delete your account until these are resolved:",
  "App.Account.Delete.preflightError":
    "Could not check whether your account can be deleted.",
  "App.Account.Delete.retry": "Try again",
  "App.Account.Delete.Errors.taskPaymentClaimPending":
    "Wait for pending task payments to settle before deleting your account.",
  "App.Account.Delete.Errors.taskPaymentClaimReviewRequired":
    "A task payment needs administrator review before your account can be deleted. Please contact support.",
  "App.Account.Delete.Errors.userOwnsOrganization":
    "Transfer ownership or delete every organization you own before deleting your account.",
  "App.Account.Delete.Errors.userIsLastVendorAdmin":
    "Promote another Vendor member to admin, or archive the Vendor's coworkers, before deleting your account.",
  "App.Account.Delete.Errors.inFlightJob":
    "Wait for in-flight jobs to finish before deleting your account.",
  "App.Account.Delete.Errors.unsettledOnChainJob":
    "Wait for on-chain job purchases to settle before deleting your account.",
  "App.Account.Delete.Errors.inFlightTask":
    "Wait for in-flight tasks to finish before deleting your account.",
  "App.Account.Delete.Errors.runningSubscription":
    "Cancel your running subscription and wait until the paid period ends.",
  "App.Account.Delete.Errors.billingLink": "Go to billing",
  "App.Account.Delete.Links.organizationSettings": "Organization settings",
  "App.Account.Delete.Links.jobs": "Jobs",
  "App.Account.Delete.Links.tasks": "Tasks",
  "App.Account.Delete.Errors.taskX402PaymentPending":
    "A task payment is still pending; contact support to have it resolved, then delete your account again.",
  "App.Account.Delete.Errors.taskX402PaymentUnresolved":
    "A task payment is in a state that blocks account deletion. Contact support, then delete your account again.",
  "App.Account.Delete.Errors.taskX402PaymentAuthorizationLive":
    "A signed task payment authorization is still live. Retry account deletion after it expires, or contact support.",
  "App.Account.Delete.Errors.taskX402PaymentBillingOwnerMismatch":
    "A task payment has inconsistent billing ownership; contact support to repair it, then delete your account again.",
  "App.Account.Delete.confirmEmail": "Type your email to confirm",
  "Library.Auth.Schema.Password.required": "Password is required",
  "Library.Auth.Schema.Email.confirmationMismatch":
    "Type the email address shown above.",
};

const passwordAccount: Account = {
  accountId: "credential-account",
  createdAt: "2026-01-01T00:00:00.000Z",
  id: "account-credential",
  providerId: "credential",
  updatedAt: "2026-01-01T00:00:00.000Z",
  userId: "user-1",
};

const googleAccount: Account = {
  accountId: "google-account",
  createdAt: "2026-01-01T00:00:00.000Z",
  id: "account-google",
  providerId: "google",
  updatedAt: "2026-01-01T00:00:00.000Z",
  userId: "user-1",
};

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/account",
  useRouter: () => ({
    push: mockRouterPush,
    refresh: mockRouterRefresh,
  }),
}));

vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: (namespace?: string) => (key: string) =>
    translations[namespace ? `${namespace}.${key}` : key] ??
    (namespace ? `${namespace}.${key}` : key),
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("@/lib/auth/auth.client", () => ({
  authClient: { signIn: { email: vi.fn(), social: vi.fn() } },
  deleteUser: (...args: unknown[]) => deleteUserMock(...args),
  useSession: () => ({
    data: { user: { email: "owner@example.com", emailVerified: true } },
    isPending: false,
  }),
}));

vi.mock("@/lib/ably/release-push-device.client", () => ({
  dropBrowserPushSubscriptionOnAccountDeletion: () => releasePushDeviceMock(),
}));

async function openDialog() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Delete account" }));
  return user;
}

describe("DeleteAccountForm", () => {
  let assignSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    releasePushDeviceMock.mockResolvedValue(undefined);
    assignSpy = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {});
  });

  it("lists mapped blockers and disables confirm while any remain", async () => {
    render(
      <DeleteAccountForm
        accounts={[passwordAccount]}
        hasPassword
        blockers={[
          "TASK_PAYMENT_CLAIM_REVIEW_REQUIRED",
          "TASK_PAYMENT_CLAIM_PENDING",
          "TASK_X402_PAYMENT_PENDING",
          "TASK_X402_PAYMENT_UNRESOLVED",
          "TASK_X402_PAYMENT_AUTHORIZATION_LIVE",
          "TASK_X402_PAYMENT_BILLING_OWNER_MISMATCH",
        ]}
      />,
    );

    await openDialog();

    expect(
      screen.getByText(
        "You cannot delete your account until these are resolved:",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "A task payment needs administrator review before your account can be deleted. Please contact support.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Wait for pending task payments to settle before deleting your account.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "A task payment is still pending; contact support to have it resolved, then delete your account again.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "A task payment is in a state that blocks account deletion. Contact support, then delete your account again.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "A signed task payment authorization is still live. Retry account deletion after it expires, or contact support.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "A task payment has inconsistent billing ownership; contact support to repair it, then delete your account again.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Yes, delete my account" }),
    ).toBeDisabled();
  });

  it("lists a running-subscription blocker with a billing link and disables confirm", async () => {
    render(
      <DeleteAccountForm
        accounts={[passwordAccount]}
        hasPassword
        blockers={["RUNNING_SUBSCRIPTION"]}
      />,
    );

    await openDialog();

    expect(
      screen.getByText(
        "Cancel your running subscription and wait until the paid period ends.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to billing" })).toHaveAttribute(
      "href",
      "/billing",
    );
    expect(
      screen.getByRole("button", { name: "Yes, delete my account" }),
    ).toBeDisabled();
  });

  it("lists owner-role and in-flight work blockers with way-out links", async () => {
    render(
      <DeleteAccountForm
        accounts={[passwordAccount]}
        hasPassword
        blockers={[
          "USER_OWNS_ORGANIZATION",
          "IN_FLIGHT_JOB",
          "UNSETTLED_ON_CHAIN_JOB",
          "IN_FLIGHT_TASK",
        ]}
        ownedOrganizationSlug="acme"
      />,
    );

    await openDialog();

    expect(
      screen.getByText(
        "Transfer ownership or delete every organization you own before deleting your account.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Organization settings" }),
    ).toHaveAttribute("href", "/organizations/acme");
    expect(
      screen.getByText(
        "Wait for in-flight jobs to finish before deleting your account.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Wait for on-chain job purchases to settle before deleting your account.",
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Jobs" })).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: "Jobs" })[0]).toHaveAttribute(
      "href",
      "/history",
    );
    expect(
      screen.getByText(
        "Wait for in-flight tasks to finish before deleting your account.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Tasks" })).toHaveAttribute(
      "href",
      "/tasks",
    );
    expect(
      screen.getByRole("button", { name: "Yes, delete my account" }),
    ).toBeDisabled();
  });

  it("blocks deletion while the user is the last Vendor admin", async () => {
    render(
      <DeleteAccountForm
        accounts={[passwordAccount]}
        hasPassword
        blockers={["USER_IS_LAST_VENDOR_ADMIN"]}
      />,
    );

    await openDialog();

    expect(
      screen.getByText(
        "Promote another Vendor member to admin, or archive the Vendor's coworkers, before deleting your account.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Yes, delete my account" }),
    ).toBeDisabled();
  });

  it("disables confirm when preflight failed to load", async () => {
    render(
      <DeleteAccountForm
        accounts={[passwordAccount]}
        hasPassword
        blockers={[]}
        preflightFailed
      />,
    );

    await openDialog();

    expect(
      screen.getByText("Could not check whether your account can be deleted."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Yes, delete my account" }),
    ).toBeDisabled();
  });

  it("retries preflight by refreshing the page", async () => {
    render(
      <DeleteAccountForm
        accounts={[passwordAccount]}
        hasPassword
        blockers={[]}
        preflightFailed
      />,
    );

    const user = await openDialog();
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(mockRouterRefresh).toHaveBeenCalledOnce();
  });

  it("maps the same codes if delete is refused after load", async () => {
    const { toast } = await import("sonner");
    deleteUserMock.mockResolvedValue({
      error: {
        code: "TASK_PAYMENT_CLAIM_PENDING",
        message: "Backend fallback",
        status: 400,
        statusText: "Bad Request",
      },
    });

    render(
      <DeleteAccountForm
        accounts={[passwordAccount]}
        hasPassword
        blockers={[]}
      />,
    );

    const user = await openDialog();
    await user.type(screen.getByLabelText("Current password"), "Password123!");
    await user.click(
      screen.getByRole("button", { name: "Yes, delete my account" }),
    );

    await waitFor(() => {
      expect(deleteUserMock).toHaveBeenCalledWith({
        password: "Password123!",
      });
    });
    expect(toast.error).toHaveBeenCalledWith(
      "Wait for pending task payments to settle before deleting your account.",
    );
  });

  it("maps an x402 blocker if delete is refused after load", async () => {
    const { toast } = await import("sonner");
    deleteUserMock.mockResolvedValue({
      error: {
        code: "TASK_X402_PAYMENT_PENDING",
        message: "Backend fallback",
        status: 400,
        statusText: "Bad Request",
      },
    });

    render(
      <DeleteAccountForm
        accounts={[passwordAccount]}
        hasPassword
        blockers={[]}
      />,
    );

    const user = await openDialog();
    await user.type(screen.getByLabelText("Current password"), "Password123!");
    await user.click(
      screen.getByRole("button", { name: "Yes, delete my account" }),
    );

    await waitFor(() => {
      expect(deleteUserMock).toHaveBeenCalledWith({
        password: "Password123!",
      });
    });
    expect(toast.error).toHaveBeenCalledWith(
      "A task payment is still pending; contact support to have it resolved, then delete your account again.",
    );
  });
  /**
   * Web Push needs no session, so the deleted account's subscription would go
   * on rendering banners on this browser, and the next reader to sign in here
   * would find the Push cell on over it.
   */
  it("releases this browser's push device once the account is gone", async () => {
    deleteUserMock.mockResolvedValue({ error: null });
    let finishRelease: () => void = () => {};
    releasePushDeviceMock.mockReturnValue(
      new Promise<void>((resolve) => {
        finishRelease = resolve;
      }),
    );

    render(
      <DeleteAccountForm
        accounts={[passwordAccount]}
        hasPassword
        blockers={[]}
      />,
    );

    const user = await openDialog();
    await user.type(screen.getByLabelText("Current password"), "Password123!");
    await user.click(
      screen.getByRole("button", { name: "Yes, delete my account" }),
    );

    await waitFor(() => {
      expect(releasePushDeviceMock).toHaveBeenCalledTimes(1);
    });
    // Finished, not merely started. A release still in flight across
    // `window.location.assign` is one the unloading page no longer holds.
    expect(assignSpy).not.toHaveBeenCalled();

    finishRelease();
    await waitFor(() => {
      expect(assignSpy).toHaveBeenCalledWith("/");
    });
  });

  /**
   * The password check can refuse the deletion. Releasing first would turn
   * push off for an account that still exists.
   */
  it("keeps push on when the delete is refused", async () => {
    deleteUserMock.mockResolvedValue({
      error: {
        code: "TASK_PAYMENT_CLAIM_PENDING",
        message: "Backend fallback",
        status: 400,
        statusText: "Bad Request",
      },
    });

    render(
      <DeleteAccountForm
        accounts={[passwordAccount]}
        hasPassword
        blockers={[]}
      />,
    );

    const user = await openDialog();
    await user.type(screen.getByLabelText("Current password"), "Password123!");
    await user.click(
      screen.getByRole("button", { name: "Yes, delete my account" }),
    );

    await waitFor(() => {
      expect(deleteUserMock).toHaveBeenCalledOnce();
    });
    expect(releasePushDeviceMock).not.toHaveBeenCalled();
  });

  /**
   * A social or email-code sign-up owns no password. Typing the account's
   * email stands in for it; Core then requires a fresh session instead.
   */
  it("confirms with the typed email when the account has no password", async () => {
    deleteUserMock.mockResolvedValue({ error: null });

    render(
      <DeleteAccountForm
        accounts={[googleAccount]}
        hasPassword={false}
        blockers={[]}
        userEmail="Owner@Example.com"
      />,
    );

    const user = await openDialog();
    expect(screen.queryByLabelText("Current password")).not.toBeInTheDocument();
    await user.type(
      screen.getByLabelText("Type your email to confirm"),
      "owner@example.com ",
    );
    await user.click(
      screen.getByRole("button", { name: "Yes, delete my account" }),
    );

    await waitFor(() => {
      expect(assignSpy).toHaveBeenCalledWith("/");
    });
    expect(deleteUserMock).toHaveBeenCalledWith({});
    expect(toast.success).not.toHaveBeenCalled();

    window.history.replaceState({}, "", "/signin");
    render(<FlashToast />);
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith("Account deleted successfully");
  });

  it("refuses an email that is not the account's", async () => {
    render(
      <DeleteAccountForm
        accounts={[googleAccount]}
        hasPassword={false}
        blockers={[]}
        userEmail="owner@example.com"
      />,
    );

    const user = await openDialog();
    await user.type(
      screen.getByLabelText("Type your email to confirm"),
      "someone@example.com",
    );
    await user.click(
      screen.getByRole("button", { name: "Yes, delete my account" }),
    );

    expect(
      await screen.findByText("Type the email address shown above."),
    ).toBeInTheDocument();
    expect(deleteUserMock).not.toHaveBeenCalled();
  });

  /**
   * Without a password Better Auth gates the delete on session age and
   * reports a stale one as `SESSION_EXPIRED`.
   */
  it("asks the viewer to sign in again when the session is too old", async () => {
    const { toast } = await import("sonner");
    deleteUserMock.mockResolvedValue({
      error: {
        code: "SESSION_EXPIRED",
        message: "Session expired",
        status: 400,
        statusText: "Bad Request",
      },
    });

    render(
      <DeleteAccountForm
        accounts={[googleAccount]}
        hasPassword={false}
        blockers={[]}
        userEmail="owner@example.com"
      />,
    );

    const user = await openDialog();
    await user.type(
      screen.getByLabelText("Type your email to confirm"),
      "owner@example.com",
    );
    await user.click(
      screen.getByRole("button", { name: "Yes, delete my account" }),
    );

    expect(
      await screen.findByText("Components.ReauthDialog.title"),
    ).toBeInTheDocument();
    // The confirmation dialog closes so the two never stack.
    expect(screen.queryByText("Are you sure?")).not.toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
    expect(releasePushDeviceMock).not.toHaveBeenCalled();
  });
});
