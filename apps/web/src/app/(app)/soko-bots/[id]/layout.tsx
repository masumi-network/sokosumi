import type { ReactNode } from "react";

import { OrganizationProductSeatRequired } from "@/components/billing/organization-product-seat-required";
import { isOrganizationProductLocked } from "@/lib/auth/is-organization-product-locked";

export const instant = false;

interface SharedSokoBotLayoutProps {
  children: ReactNode;
}

/** A shared bot's console needs the same seat and messages as one's own. */
export default async function SharedSokoBotLayout({
  children,
}: SharedSokoBotLayoutProps) {
  if (await isOrganizationProductLocked()) {
    return <OrganizationProductSeatRequired />;
  }

  return children;
}
