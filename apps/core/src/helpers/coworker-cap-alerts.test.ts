import { MemberRole, NotificationKind } from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, createNotificationMock, emitCoreWarningMock } = vi.hoisted(
  () => ({
    prismaMock: {
      $queryRaw: vi.fn(),
      workspace: { findUnique: vi.fn() },
      coworker: { findUnique: vi.fn() },
      member: { findMany: vi.fn() },
    },
    createNotificationMock: vi.fn().mockResolvedValue({ created: true }),
    emitCoreWarningMock: vi.fn(),
  }),
);

vi.mock("@/lib/db/prisma", () => ({
  default: prismaMock,
}));

vi.mock("@/helpers/notifications", () => ({
  createNotification: createNotificationMock,
}));

vi.mock("@/lib/evlog", () => ({
  emitCoreWarning: emitCoreWarningMock,
}));

import {
  COMMIT_VERIFY_DELAYS_MS,
  emitCoworkerCapAlertsIfNeeded,
} from "./coworker-cap-alerts";

const CENTS = 10_000_000_000n;

describe("emitCoworkerCapAlertsIfNeeded", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.workspace.findUnique.mockResolvedValue({
      userId: "user_1",
      organizationId: null,
    });
    prismaMock.coworker.findUnique.mockResolvedValue({
      name: "Research Bot",
    });
    prismaMock.member.findMany.mockResolvedValue([]);
  });

  it("covers >20s total commit verification backoff across slow transactions", () => {
    const totalMs = COMMIT_VERIFY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);
    expect(totalMs).toBeGreaterThanOrEqual(20_000);
  });

  it("emits cap alert after a slow transaction commits on a later probe", async () => {
    prismaMock.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: "tx_slow" }]);

    await emitCoworkerCapAlertsIfNeeded({
      coworkerId: "cow_1",
      workspaceId: "ws_1",
      grantId: "grant_1",
      network: "mainnet",
      transactionId: "tx_slow",
      maxDailyCents: 10n * CENTS,
      maxMonthlyCents: null,
      spent24hAfterCents: 10n * CENTS,
      spent30dAfterCents: 10n * CENTS,
      commitVerifyDelaysMs: [0, 0, 0, 0, 0, 0, 0],
    });

    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(6);
    expect(emitCoreWarningMock).not.toHaveBeenCalled();
    expect(createNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user_1",
        kind: NotificationKind.SYSTEM,
        referenceId: "grant_1",
        messageKey: "Notifications.Billing.coworkerCapReached",
      }),
    );
  });

  it("skips alerting and logs a warning when the debit transaction never commits", async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);

    await emitCoworkerCapAlertsIfNeeded({
      coworkerId: "cow_1",
      workspaceId: "ws_1",
      grantId: "grant_1",
      network: "mainnet",
      transactionId: "tx_rolled_back",
      maxDailyCents: 10n * CENTS,
      maxMonthlyCents: null,
      spent24hAfterCents: 8n * CENTS,
      spent30dAfterCents: 8n * CENTS,
      commitVerifyDelaysMs: [0, 0, 0],
    });

    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(3);
    expect(createNotificationMock).not.toHaveBeenCalled();
    expect(emitCoreWarningMock).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "coworker_cap_alert_unconfirmed_tx",
        transactionId: "tx_rolled_back",
      }),
      expect.objectContaining({
        message: expect.stringContaining("Skipped Coworker cap alert"),
      }),
    );
  });

  it("delivers org workspace cap alerts to OWNER and ADMIN members", async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([{ id: "tx_org" }]);
    prismaMock.workspace.findUnique.mockResolvedValueOnce({
      userId: null,
      organizationId: "org_1",
    });
    prismaMock.member.findMany.mockResolvedValueOnce([
      { userId: "owner_1", role: MemberRole.OWNER },
      { userId: "admin_1", role: MemberRole.ADMIN },
    ]);

    await emitCoworkerCapAlertsIfNeeded({
      coworkerId: "cow_1",
      workspaceId: "ws_org",
      grantId: "grant_org",
      network: "mainnet",
      transactionId: "tx_org",
      maxDailyCents: 10n * CENTS,
      maxMonthlyCents: 100n * CENTS,
      spent24hAfterCents: 8n * CENTS,
      spent30dAfterCents: 8n * CENTS,
      commitVerifyDelaysMs: [0],
    });

    expect(createNotificationMock).toHaveBeenCalledTimes(2);
    expect(createNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "owner_1",
        messageKey: "Notifications.Billing.coworkerCapWarning",
      }),
    );
    expect(createNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "admin_1",
        messageKey: "Notifications.Billing.coworkerCapWarning",
      }),
    );
  });
});
