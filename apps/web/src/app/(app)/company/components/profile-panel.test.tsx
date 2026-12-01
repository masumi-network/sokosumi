import type { Company } from "@sokosumi/core-client";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const putProfile = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/services/company.client", () => ({
  companyService: { putProfile },
}));
vi.mock("../use-company", () => ({
  useCompany: (initialData: Company) => ({ data: initialData }),
  useCompanyWrite: () => ({
    run: (write: () => Promise<unknown>) => write(),
    busy: false,
  }),
}));

import { ProfilePanel } from "./profile-panel";

const company = (legalName: string | null) =>
  ({
    profile: {
      source: legalName ? "profile" : "none",
      profile: legalName
        ? {
            legal: { legalName },
            tradingName: null,
            headcount: null,
            description: null,
          }
        : null,
    },
  }) as unknown as Company;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ProfilePanel", () => {
  it("asks for the legal name in any section until the profile has one", async () => {
    render(<ProfilePanel company={company(null)} />);
    // The addresses card: the second "Add" after the legal entity.
    await userEvent.click(screen.getAllByText("summary.add")[1]);

    await userEvent.type(
      screen.getByLabelText("fields.legalName"),
      "Ada Labs AG",
    );
    await userEvent.type(
      screen.getByLabelText("fields.registeredOffice"),
      "1 Test Street",
    );
    await userEvent.click(screen.getByText("save"));

    expect(putProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        legal: expect.objectContaining({
          legalName: "Ada Labs AG",
          registeredOffice: "1 Test Street",
        }),
      }),
    );
  });

  it("leaves the legal name out of other sections once it is set", async () => {
    render(<ProfilePanel company={company("Ada Labs AG")} />);
    // The summary's Edit, before the legal entity card's.
    await userEvent.click(screen.getAllByText("summary.edit")[0]);

    expect(screen.queryByLabelText("fields.legalName")).toBeNull();
    expect(screen.getByLabelText("fields.tradingName")).toBeTruthy();
  });
});
