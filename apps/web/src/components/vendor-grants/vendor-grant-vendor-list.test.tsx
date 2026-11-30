import type { VendorGrant } from "@sokosumi/core-client";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { VendorGrantVendorList } from "./vendor-grant-vendor-list";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ dateTime: () => "Nov 28, 2026" }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("@/contexts/notification-provider", () => ({
  useNotifications: () => ({ refetch: vi.fn() }),
}));

vi.mock("@/lib/actions/workspace-approval-action", () => ({}));

const grant = {
  id: "g1",
  vendorId: "v1",
  vendorName: "Acme",
  vendorSlug: "acme",
  workspaceId: "w1",
  permission: "workspace",
  status: "GRANTED",
  requestedByUserId: null,
  resolvedAt: new Date("2026-11-28T10:00:00Z"),
  resolvedById: "u1",
  grantedOnWorkspaceCreate: false,
  createdAt: new Date("2026-11-28T10:00:00Z"),
  updatedAt: new Date("2026-11-28T10:00:00Z"),
} as VendorGrant;

function renderList(overrides: Partial<VendorGrant>) {
  const entry = { ...grant, ...overrides };
  render(
    <VendorGrantVendorList
      entries={[
        {
          vendorId: entry.vendorId,
          vendorName: entry.vendorName,
          vendorSlug: entry.vendorSlug,
          grant: entry,
        },
      ]}
      mode="organization"
      organizationId="o1"
      emptyLabel="empty"
      namespace="App.Organizations.OrganizationDetail.VendorGrants"
    />,
  );
}

describe("VendorGrantVendorList", () => {
  it("says Sokosumi added a grant only when the grant records it", () => {
    renderList({ grantedOnWorkspaceCreate: true });

    expect(screen.getByText("grantedOnWorkspaceCreate")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "revoke" })).toBeEnabled();
  });

  it("keeps the plain date for grants without that record, whatever the vendor", () => {
    renderList({ vendorName: "Serviceplan", vendorSlug: "serviceplan" });

    expect(screen.getByText("grantedSince")).toBeInTheDocument();
    expect(
      screen.queryByText("grantedOnWorkspaceCreate"),
    ).not.toBeInTheDocument();
  });
});
