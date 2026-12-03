import {
  type AdminCmoWaitlistEntry,
  AdminCmoWaitlistStatus,
} from "@sokosumi/core-client";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "../../../../messages/en.json";
import { CmoWaitlistTable } from "./cmo-waitlist-table";

const updateActionMock = vi.fn();
const deleteActionMock = vi.fn();

vi.mock("@/lib/actions/admin-cmo-waitlist/action", () => ({
  updateAdminCmoWaitlistEntryAction: (...args: unknown[]) =>
    updateActionMock(...args),
  deleteAdminCmoWaitlistEntryAction: (...args: unknown[]) =>
    deleteActionMock(...args),
}));

const FIXTURE_ENTRIES: AdminCmoWaitlistEntry[] = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    email: "maya@acme.com",
    name: "Maya",
    website: "https://acme.com/",
    status: AdminCmoWaitlistStatus.WAITLIST,
    position: 1,
    referralCode: "maya1234",
    referredBy: null,
    referralCount: 2,
    cusoCard: "idea",
    sharedOnX: true,
    bonusSpots: 0,
    totalBoost: 120,
    vipToken: null,
    vipInviteUrl: null,
    referralUrl: "https://www.cmo.xyz/?ref=maya1234",
    invitedBy: null,
    inviterRole: null,
    inviterAvatar: null,
    vipNote: null,
    claimedUserId: null,
    createdAt: new Date("2026-01-01T10:00:00.000Z"),
    updatedAt: new Date("2026-01-01T10:00:00.000Z"),
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    email: "alex@startup.io",
    name: "Alex",
    website: "https://startup.io/",
    status: AdminCmoWaitlistStatus.VIP_INVITED,
    position: null,
    referralCode: "alex5678",
    referredBy: "maya1234",
    referralCount: 0,
    cusoCard: null,
    sharedOnX: false,
    bonusSpots: 0,
    totalBoost: 0,
    vipToken: "vip_alex99",
    vipInviteUrl: "https://www.cmo.xyz/invite/?token=vip_alex99",
    referralUrl: "https://www.cmo.xyz/?ref=alex5678",
    invitedBy: "Patrick Tobler",
    inviterRole: "Co-founder, CMO.XYZ",
    inviterAvatar: "/assets/patrick-tobler.webp",
    vipNote: null,
    claimedUserId: null,
    createdAt: new Date("2026-01-02T10:00:00.000Z"),
    updatedAt: new Date("2026-01-02T10:00:00.000Z"),
  },
];

function renderTable() {
  return render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={en}
      formats={{
        dateTime: {
          dateTimeMedium: { dateStyle: "medium", timeStyle: "short" },
        },
      }}
    >
      <CmoWaitlistTable
        entries={FIXTURE_ENTRIES}
        defaultInviterName="Patrick Tobler"
      />
    </NextIntlClientProvider>,
  );
}

describe("CmoWaitlistTable", () => {
  it("renders ranked waitlist and VIP entries and filters by search", () => {
    renderTable();

    expect(screen.getByText("#1")).toBeTruthy();
    expect(screen.getByText(/maya@acme\.com/)).toBeTruthy();
    expect(screen.getByText(/alex@startup\.io/)).toBeTruthy();
    expect(screen.getByText("Copy VIP link")).toBeTruthy();

    const search = screen.getByPlaceholderText(
      "Search email, name, website, or code...",
    );
    fireEvent.change(search, { target: { value: "startup.io" } });

    expect(screen.queryByText(/maya@acme\.com/)).toBeNull();
    expect(screen.getByText(/alex@startup\.io/)).toBeTruthy();
  });
});
