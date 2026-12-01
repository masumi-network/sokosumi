import type { DataRoomCompany } from "@sokosumi/core-client";

/**
 * The newsletter footer from the Company Profile: legal name, postal address,
 * registration, VAT ID and contact email, one per line. Null without a legal
 * name, so the caller can send the person to fill the profile first.
 */
export function companyFooter(
  legal: DataRoomCompany,
  labels: {
    registration: (value: string) => string;
    vat: (value: string) => string;
  },
): string | null {
  const name = legal.legalName.trim();
  if (!name) return null;
  const address =
    (legal.businessAddress?.trim() || legal.registeredOffice?.trim()) ?? "";
  const registration = [legal.registrationAuthority, legal.registrationNumber]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(", ");
  const vat = legal.vatId?.trim();
  return [
    name,
    address,
    registration && labels.registration(registration),
    vat && labels.vat(vat),
    legal.contactEmail?.trim(),
  ]
    .filter(Boolean)
    .join("\n");
}
