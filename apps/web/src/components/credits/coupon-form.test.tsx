import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

import CouponForm from "@/components/credits/coupon-form";

const mockRouterPush = vi.fn();
const claimFreeCreditsWithCouponMock = vi.fn();
const viewCreditsMock = vi.fn();
const beginCheckoutMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockRouterPush,
  }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => {
    if (key === "couponExpiryPolicyNotice") {
      return "Promotional credits may expire; terms vary by coupon or offer.";
    }
    return key;
  },
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("@/lib/actions/credits/action", () => ({
  claimFreeCreditsWithCoupon: (...args: unknown[]) =>
    claimFreeCreditsWithCouponMock(...args),
}));
vi.mock("@/lib/actions/errors/error-codes/common", () => ({
  CommonErrorCode: {
    UNAUTHENTICATED: "UNAUTHENTICATED",
    UNAUTHORIZED: "UNAUTHORIZED",
  },
}));
vi.mock("@/lib/actions/errors/error-codes/credits", () => ({
  CreditsErrorCode: {
    INVALID_COUPON: "INVALID_COUPON",
  },
}));

vi.mock("@/lib/gtm-events", () => ({
  fireGTMEvent: {
    viewCredits: () => viewCreditsMock(),
    beginCheckout: () => beginCheckoutMock(),
  },
}));

describe("CouponForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not submit when coupon code is empty", async () => {
    const user = userEvent.setup();
    render(<CouponForm organization={null} />);

    await user.click(screen.getByRole("button", { name: "couponButton" }));

    expect(claimFreeCreditsWithCouponMock).not.toHaveBeenCalled();
    expect(screen.getByText("Errors.couponRequired")).toBeInTheDocument();
  });

  it("shows a rejected code on the field instead of a toast", async () => {
    const user = userEvent.setup();
    claimFreeCreditsWithCouponMock.mockResolvedValue({
      ok: false,
      error: { code: "INVALID_COUPON" },
    });
    render(<CouponForm organization={null} />);

    const input = screen.getByRole("textbox", { name: "couponLabel" });
    await user.type(input, "SPRING");
    await user.click(screen.getByRole("button", { name: "couponButton" }));

    expect(await screen.findByText("Errors.invalidCoupon")).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveFocus();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows an error when the request never reaches the server", async () => {
    const user = userEvent.setup();
    claimFreeCreditsWithCouponMock.mockRejectedValue(
      new TypeError("Failed to fetch"),
    );
    render(<CouponForm organization={null} />);

    await user.type(
      screen.getByRole("textbox", { name: "couponLabel" }),
      "SPRING",
    );
    await user.click(screen.getByRole("button", { name: "couponButton" }));

    expect(toast.error).toHaveBeenCalledWith("Error.title");
  });

  it("renders the coupon expiry notice", () => {
    render(<CouponForm organization={null} />);

    expect(
      screen.getByText(
        "Promotional credits may expire; terms vary by coupon or offer.",
      ),
    ).toBeInTheDocument();
  });

  it("submits trimmed coupon code", async () => {
    const user = userEvent.setup();
    claimFreeCreditsWithCouponMock.mockResolvedValue({
      ok: false,
      error: { code: "INVALID_COUPON" },
    });

    render(<CouponForm organization={null} />);

    await user.type(
      screen.getByRole("textbox", {
        name: "couponLabel",
      }),
      "  SAVE100  ",
    );
    await user.click(screen.getByRole("button", { name: "couponButton" }));

    expect(claimFreeCreditsWithCouponMock).toHaveBeenCalledWith({
      organizationId: null,
      couponId: "SAVE100",
    });
  });
});
