import { describe, expect, it } from "vitest";

import { companyFooter } from "./company-footer";

const labels = {
  registration: (value: string) => `Reg. ${value}`,
  vat: (value: string) => `VAT ${value}`,
};

describe("companyFooter", () => {
  it("writes the name, address, registration, VAT ID and email on their own lines", () => {
    expect(
      companyFooter(
        {
          legalName: "utxo AG",
          businessAddress: "Bahnhofstrasse 1\n6300 Zug, Switzerland",
          registeredOffice: "Baarerstrasse 2, 6300 Zug",
          registrationAuthority: "Commercial register Zug",
          registrationNumber: "CHE-123.456.789",
          vatId: "CHE-123.456.789 MWST",
          contactEmail: "hello@utxo.ag",
        },
        labels,
      ),
    ).toBe(
      [
        "utxo AG",
        "Bahnhofstrasse 1",
        "6300 Zug, Switzerland",
        "Reg. Commercial register Zug, CHE-123.456.789",
        "VAT CHE-123.456.789 MWST",
        "hello@utxo.ag",
      ].join("\n"),
    );
  });

  it("falls back to the registered office and skips what is missing", () => {
    expect(
      companyFooter(
        {
          legalName: "Acme Inc.",
          registeredOffice: "  1 Main St, Dover, DE  ",
          registrationNumber: "7654321",
          vatId: " ",
        },
        labels,
      ),
    ).toBe("Acme Inc.\n1 Main St, Dover, DE\nReg. 7654321");
  });

  it("returns null without a legal name", () => {
    expect(
      companyFooter({ legalName: "  ", businessAddress: "1 Main St" }, labels),
    ).toBeNull();
  });

  it("returns null without a postal address", () => {
    expect(
      companyFooter(
        { legalName: "Acme Inc.", registrationNumber: "7654321" },
        labels,
      ),
    ).toBeNull();
  });
});
