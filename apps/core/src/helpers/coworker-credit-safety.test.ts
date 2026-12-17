import { TaskStatus, VendorTrustTier } from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import { describe, expect, it } from "vitest";

import type { CoworkerAuthenticationContext } from "@/middleware/auth";

import {
  assertMasumiPaymentTimestamps,
  BASELINE_BINDING_TASK_STATUSES,
  CHARGEABLE_TASK_STATUSES,
  isLegacyUnrestrictedCoworker,
  isRestrictedThirdPartyCoworker,
  MS_PER_DAY,
  requireDirectCoworkerBillingAllowed,
  requireTaskStatusChargeable,
  requireThirdPartyMainnetSpendAllowed,
} from "./coworker-credit-safety";

function coworkerCtx(
  overrides: Partial<CoworkerAuthenticationContext> = {},
): CoworkerAuthenticationContext {
  return {
    actor: "coworker",
    coworkerId: "cow_1",
    vendorId: "ven_1",
    ...overrides,
  };
}

function catchHttpError(fn: () => void): { status: number; kind?: string } {
  try {
    fn();
    throw new Error("Expected HTTPException to be thrown");
  } catch (error) {
    expect(error).toBeInstanceOf(HTTPException);
    const httpErr = error as HTTPException;
    const cause = httpErr.cause as { kind?: string } | undefined;
    return { status: httpErr.status, kind: cause?.kind };
  }
}

describe("coworker-credit-safety", () => {
  describe("grandfathering & trust tier isolation", () => {
    it("fails closed to THIRD_PARTY and non-grandfathered when omitted", () => {
      const ctx = coworkerCtx();
      expect(isLegacyUnrestrictedCoworker(ctx, "mainnet")).toBe(false);
      expect(isRestrictedThirdPartyCoworker(ctx, "mainnet")).toBe(true);
    });

    it("honors legacyUnrestricted on Mainnet only, never on Preprod", () => {
      const ctx = coworkerCtx({
        trustTier: VendorTrustTier.THIRD_PARTY,
        legacyUnrestricted: true,
      });
      expect(isLegacyUnrestrictedCoworker(ctx, "mainnet")).toBe(true);
      expect(isRestrictedThirdPartyCoworker(ctx, "mainnet")).toBe(false);
      expect(isLegacyUnrestrictedCoworker(ctx, "preprod")).toBe(false);
      expect(isRestrictedThirdPartyCoworker(ctx, "preprod")).toBe(true);
      // Fails closed when network is omitted (never falls back to NETWORK=Mainnet env).
      expect(isLegacyUnrestrictedCoworker(ctx)).toBe(false);
      expect(isRestrictedThirdPartyCoworker(ctx)).toBe(true);
      expect(
        isLegacyUnrestrictedCoworker({ ...ctx, requestNetwork: "preprod" }),
      ).toBe(false);
      expect(
        isLegacyUnrestrictedCoworker({ ...ctx, requestNetwork: "mainnet" }),
      ).toBe(true);
    });

    it("does not restrict FIRST_PARTY or VERIFIED coworkers", () => {
      expect(
        isRestrictedThirdPartyCoworker(
          coworkerCtx({ trustTier: VendorTrustTier.FIRST_PARTY }),
          "mainnet",
        ),
      ).toBe(false);
      expect(
        isRestrictedThirdPartyCoworker(
          coworkerCtx({ trustTier: VendorTrustTier.VERIFIED }),
          "mainnet",
        ),
      ).toBe(false);
    });
  });

  describe("requireDirectCoworkerBillingAllowed", () => {
    it("rejects THIRD_PARTY with 403 coworker_billing_not_allowed", () => {
      const err = catchHttpError(() =>
        requireDirectCoworkerBillingAllowed(
          coworkerCtx({ trustTier: VendorTrustTier.THIRD_PARTY }),
        ),
      );
      expect(err).toEqual({
        status: 403,
        kind: CORE_API_ERROR_KINDS.COWORKER_BILLING_NOT_ALLOWED,
      });
    });

    it("allows FIRST_PARTY and VERIFIED vendors", () => {
      expect(() =>
        requireDirectCoworkerBillingAllowed(
          coworkerCtx({ trustTier: VendorTrustTier.FIRST_PARTY }),
        ),
      ).not.toThrow();
      expect(() =>
        requireDirectCoworkerBillingAllowed(
          coworkerCtx({ trustTier: VendorTrustTier.VERIFIED }),
        ),
      ).not.toThrow();
    });
  });

  describe("active-task status gates", () => {
    it("allows only READY, RUNNING, AWAITING_EXTERNAL, and CREDITS_TOPPED_UP for charges", () => {
      for (const status of Object.values(TaskStatus)) {
        if (CHARGEABLE_TASK_STATUSES.has(status)) {
          expect(() => requireTaskStatusChargeable(status)).not.toThrow();
        } else {
          const err = catchHttpError(() => requireTaskStatusChargeable(status));
          expect(err).toEqual({
            status: 422,
            kind: CORE_API_ERROR_KINDS.TASK_STATUS_NOT_CHARGEABLE,
          });
        }
      }
    });

    it("excludes DRAFT, QUEUED, GRANT_PENDING, COMPLETED, FAILED, and CANCELED from baseline binding", () => {
      const baseline = new Set(BASELINE_BINDING_TASK_STATUSES);
      for (const forbidden of [
        TaskStatus.DRAFT,
        TaskStatus.QUEUED,
        TaskStatus.GRANT_PENDING,
        TaskStatus.COMPLETED,
        TaskStatus.FAILED,
        TaskStatus.CANCELED,
      ]) {
        expect(baseline.has(forbidden)).toBe(false);
      }
      for (const allowed of [
        TaskStatus.READY,
        TaskStatus.RUNNING,
        TaskStatus.AWAITING_EXTERNAL,
        TaskStatus.INPUT_REQUIRED,
        TaskStatus.APPROVAL_REQUIRED,
        TaskStatus.AUTHENTICATION_REQUIRED,
        TaskStatus.OUT_OF_CREDITS,
        TaskStatus.CREDITS_TOPPED_UP,
      ]) {
        expect(baseline.has(allowed)).toBe(true);
      }
    });
  });

  describe("requireThirdPartyMainnetSpendAllowed", () => {
    it("blocks non-grandfathered THIRD_PARTY on Mainnet and allows Preprod", () => {
      const ctx = coworkerCtx({
        trustTier: VendorTrustTier.THIRD_PARTY,
        legacyUnrestricted: false,
      });
      const err = catchHttpError(() =>
        requireThirdPartyMainnetSpendAllowed(ctx, { network: "mainnet" }),
      );
      expect(err).toEqual({
        status: 403,
        kind: CORE_API_ERROR_KINDS.COWORKER_MAINNET_SPEND_DISABLED,
      });
      expect(() =>
        requireThirdPartyMainnetSpendAllowed(ctx, { network: "preprod" }),
      ).not.toThrow();
    });

    it("allows grandfathered and FIRST_PARTY coworkers on Mainnet", () => {
      expect(() =>
        requireThirdPartyMainnetSpendAllowed(
          coworkerCtx({
            trustTier: VendorTrustTier.THIRD_PARTY,
            legacyUnrestricted: true,
          }),
          { network: "mainnet" },
        ),
      ).not.toThrow();
      expect(() =>
        requireThirdPartyMainnetSpendAllowed(
          coworkerCtx({ trustTier: VendorTrustTier.FIRST_PARTY }),
          { network: "mainnet" },
        ),
      ).not.toThrow();
    });
  });

  describe("assertMasumiPaymentTimestamps", () => {
    const now = new Date("2026-12-07T12:00:00.000Z");
    const nowMs = BigInt(now.getTime());
    const thirdParty = coworkerCtx({
      trustTier: VendorTrustTier.THIRD_PARTY,
      legacyUnrestricted: false,
    });

    it("rejects unlockTime < submitResultTime + 7 days for THIRD_PARTY with dispute_window_too_short", () => {
      const payBy = nowMs + 60_000n;
      const submit = payBy + 60_000n;
      const unlock = submit + BigInt(6 * MS_PER_DAY);
      const ext = unlock + BigInt(MS_PER_DAY);

      const err = catchHttpError(() =>
        assertMasumiPaymentTimestamps({
          authContext: thirdParty,
          network: "preprod",
          payByTime: payBy.toString(),
          submitResultTime: submit.toString(),
          unlockTime: unlock.toString(),
          externalDisputeUnlockTime: ext.toString(),
          now,
        }),
      );
      expect(err).toEqual({
        status: 422,
        kind: CORE_API_ERROR_KINDS.DISPUTE_WINDOW_TOO_SHORT,
      });
    });

    it("accepts exact 7-day dispute window (in ms or Unix seconds)", () => {
      const payBy = nowMs + 60_000n;
      const submit = payBy + 60_000n;
      const unlock = submit + BigInt(7 * MS_PER_DAY);
      const ext = unlock + BigInt(7 * MS_PER_DAY);

      expect(() =>
        assertMasumiPaymentTimestamps({
          authContext: thirdParty,
          network: "preprod",
          payByTime: payBy.toString(),
          submitResultTime: submit.toString(),
          unlockTime: unlock.toString(),
          externalDisputeUnlockTime: ext.toString(),
          now,
        }),
      ).not.toThrow();

      // Unix seconds variant (as MIP-003 start_job can return)
      expect(() =>
        assertMasumiPaymentTimestamps({
          authContext: thirdParty,
          network: "preprod",
          payByTime: Number(payBy / 1_000n),
          submitResultTime: Number(submit / 1_000n),
          unlockTime: Number(unlock / 1_000n),
          externalDisputeUnlockTime: Number(ext / 1_000n),
          now,
        }),
      ).not.toThrow();
    });

    it("rejects past payByTime and non-monotonic timestamps", () => {
      const pastPayBy = nowMs - 1_000n;
      const submit = nowMs + 60_000n;
      const unlock = submit + BigInt(7 * MS_PER_DAY);
      const ext = unlock + BigInt(MS_PER_DAY);

      expect(
        catchHttpError(() =>
          assertMasumiPaymentTimestamps({
            authContext: thirdParty,
            network: "preprod",
            payByTime: pastPayBy.toString(),
            submitResultTime: submit.toString(),
            unlockTime: unlock.toString(),
            externalDisputeUnlockTime: ext.toString(),
            now,
          }),
        ).status,
      ).toBe(422);

      expect(
        catchHttpError(() =>
          assertMasumiPaymentTimestamps({
            authContext: thirdParty,
            network: "preprod",
            payByTime: (nowMs + 120_000n).toString(),
            submitResultTime: (nowMs + 60_000n).toString(),
            unlockTime: unlock.toString(),
            externalDisputeUnlockTime: ext.toString(),
            now,
          }),
        ).status,
      ).toBe(422);
    });

    it("rejects excessive upper bounds (>60d unlock or >30d external dispute)", () => {
      const payBy = nowMs + 60_000n;
      const submit = payBy + 60_000n;
      expect(
        catchHttpError(() =>
          assertMasumiPaymentTimestamps({
            authContext: thirdParty,
            network: "preprod",
            payByTime: payBy.toString(),
            submitResultTime: submit.toString(),
            unlockTime: (submit + BigInt(61 * MS_PER_DAY)).toString(),
            externalDisputeUnlockTime: (
              submit + BigInt(62 * MS_PER_DAY)
            ).toString(),
            now,
          }),
        ).status,
      ).toBe(422);

      const unlock = submit + BigInt(7 * MS_PER_DAY);
      expect(
        catchHttpError(() =>
          assertMasumiPaymentTimestamps({
            authContext: thirdParty,
            network: "preprod",
            payByTime: payBy.toString(),
            submitResultTime: submit.toString(),
            unlockTime: unlock.toString(),
            externalDisputeUnlockTime: (
              unlock + BigInt(31 * MS_PER_DAY)
            ).toString(),
            now,
          }),
        ).status,
      ).toBe(422);
    });
  });
});
