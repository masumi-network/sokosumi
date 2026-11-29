import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { VendorGrantCreateForm } from "./vendor-grant-create-form";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const onCreate = vi.fn();

function renderForm() {
  render(
    <VendorGrantCreateForm
      vendors={[
        { id: "v1", name: "Acme" },
        { id: "v2", name: "Globex" },
      ]}
      disabledVendorIds={["v1"]}
      namespace="App.Organizations.OrganizationDetail.VendorGrants"
      onCreate={onCreate}
    />,
  );
}

describe("VendorGrantCreateForm", () => {
  beforeEach(() => {
    onCreate.mockReset();
    onCreate.mockResolvedValue({ ok: true, value: { grantId: "g1" } });
  });

  it("starts with no vendor chosen and cannot grant until one is", () => {
    renderForm();

    expect(
      screen.getByRole("combobox", { name: "vendorLabel" }),
    ).toHaveTextContent("vendorPlaceholder");
    expect(screen.getByRole("button", { name: "submit" })).toBeDisabled();
  });

  it("grants only the vendor the person picks", async () => {
    renderForm();

    fireEvent.click(screen.getByRole("combobox", { name: "vendorLabel" }));
    fireEvent.click(await screen.findByRole("option", { name: "Globex" }));
    fireEvent.click(screen.getByRole("button", { name: "submit" }));

    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith({ vendorId: "v2" }),
    );
    expect(onCreate).toHaveBeenCalledTimes(1);
  });
});
