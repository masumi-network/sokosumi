import { TaskStatus, VendorTrustTier } from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { forbidden, unprocessableEntity } from "@/helpers/error";
import { chargesCredits } from "@/lib/credits/policy";
import type { NetworkScope } from "@/lib/db/network-scope";
import type { Network } from "@/lib/network";
import {
  type AuthenticationContext,
  type CoworkerAuthenticationContext,
  isCoworkerAuthContext,
} from "@/middleware/auth";

export const MS_PER_DAY = 24 * 60 * 60 * 1_000;
export const THIRD_PARTY_MIN_MASUMI_DISPUTE_WINDOW_MS = BigInt(7 * MS_PER_DAY);
export const THIRD_PARTY_MAX_MASUMI_UNLOCK_AFTER_SUBMIT_MS = BigInt(
  60 * MS_PER_DAY,
);
export const THIRD_PARTY_MAX_MASUMI_EXTERNAL_DISPUTE_AFTER_UNLOCK_MS = BigInt(
  30 * MS_PER_DAY,
);

/**
 * Task statuses that allow credit debits (events, jobs, x402 jobs, x402 payments).
 * Terminal, draft, queued, parked, and human-input/approval waiting states never debit.
 */
export const CHARGEABLE_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set([
  TaskStatus.READY,
  TaskStatus.RUNNING,
  TaskStatus.AWAITING_EXTERNAL,
  TaskStatus.CREDITS_TOPPED_UP,
]);

/**
 * Active non-parked task statuses that may establish coworker baseline context binding.
 * Excludes DRAFT, QUEUED, GRANT_PENDING, and terminal statuses (COMPLETED, FAILED, CANCELED).
 */
export const BASELINE_BINDING_TASK_STATUSES: readonly TaskStatus[] = [
  TaskStatus.READY,
  TaskStatus.RUNNING,
  TaskStatus.AWAITING_EXTERNAL,
  TaskStatus.INPUT_REQUIRED,
  TaskStatus.APPROVAL_REQUIRED,
  TaskStatus.AUTHENTICATION_REQUIRED,
  TaskStatus.OUT_OF_CREDITS,
  TaskStatus.CREDITS_TOPPED_UP,
];

const DIRECT_BILLING_TRUST_TIERS: ReadonlySet<VendorTrustTier> = new Set([
  VendorTrustTier.FIRST_PARTY,
  VendorTrustTier.VERIFIED,
]);

/** Fail-closed trust tier lookup on a coworker authentication context. */
export function getCoworkerTrustTier(
  authContext: Pick<CoworkerAuthenticationContext, "trustTier">,
): VendorTrustTier {
  return authContext.trustTier ?? VendorTrustTier.THIRD_PARTY;
}

/**
 * Whether this coworker carries active Mainnet grandfathering.
 * Always false on Preprod and fails closed whenever the request network is
 * unknown or omitted so Preprod requests can never inherit Mainnet privileges.
 */
export function isLegacyUnrestrictedCoworker(
  authContext: Pick<CoworkerAuthenticationContext, "legacyUnrestricted"> & {
    requestNetwork?: Network;
  },
  network?: Network,
): boolean {
  if (authContext.legacyUnrestricted !== true) {
    return false;
  }
  const effectiveNetwork = network ?? authContext.requestNetwork;
  if (!effectiveNetwork) {
    return false;
  }
  return chargesCredits(effectiveNetwork);
}

/**
 * True when the caller is a non-grandfathered THIRD_PARTY coworker subject to
 * third-party route restrictions, 7-day Masumi dispute floors, and credit safety gates.
 */
export function isRestrictedThirdPartyCoworker(
  authContext: AuthenticationContext,
  network?: Network,
): authContext is CoworkerAuthenticationContext {
  if (!isCoworkerAuthContext(authContext)) {
    return false;
  }
  if (isLegacyUnrestrictedCoworker(authContext, network)) {
    return false;
  }
  return getCoworkerTrustTier(authContext) === VendorTrustTier.THIRD_PARTY;
}

/**
 * Direct self-reported coworker billing (`POST /v1/coworkers/me/usage` and
 * `TaskEvent.credits`) is restricted to FIRST_PARTY and VERIFIED vendors.
 */
export function requireDirectCoworkerBillingAllowed(
  authContext: AuthenticationContext,
): void {
  if (!isCoworkerAuthContext(authContext)) {
    return;
  }
  if (!DIRECT_BILLING_TRUST_TIERS.has(getCoworkerTrustTier(authContext))) {
    throw forbidden(
      "Direct self-reported credit billing is restricted to first-party and verified vendors",
      { kind: CORE_API_ERROR_KINDS.COWORKER_BILLING_NOT_ALLOWED },
    );
  }
}

/**
 * Ensures the task is in an active chargeable execution state before debiting credits.
 */
export function requireTaskStatusChargeable(status: TaskStatus): void {
  if (!CHARGEABLE_TASK_STATUSES.has(status)) {
    throw unprocessableEntity(
      `Task in status ${status} cannot be charged credits`,
      { kind: CORE_API_ERROR_KINDS.TASK_STATUS_NOT_CHARGEABLE },
    );
  }
}

/**
 * Phase 1 Mainnet spend freeze: blocks non-grandfathered THIRD_PARTY coworkers
 * from spending Mainnet credits (`chargesCredits(scope.network) === true`)
 * while allowing Preprod testing until Phase 2 Spend Guard ships.
 */
export function requireThirdPartyMainnetSpendAllowed(
  authContext: AuthenticationContext,
  scope: Pick<NetworkScope, "network">,
): void {
  if (
    isRestrictedThirdPartyCoworker(authContext, scope.network) &&
    chargesCredits(scope.network)
  ) {
    throw forbidden(
      "Third-party coworker Mainnet credit spending is disabled until workspace spend controls are enabled",
      { kind: CORE_API_ERROR_KINDS.COWORKER_MAINNET_SPEND_DISABLED },
    );
  }
}

/**
 * Normalizes a Masumi timestamp (seconds or milliseconds) to epoch milliseconds.
 * Masumi payment-node payloads use milliseconds (13+ digits), while some MIP-003
 * `start_job` seller responses return Unix seconds (10 digits).
 */
export function normalizeMasumiTimestampToMs(
  raw: bigint | number | string,
): bigint {
  const value = typeof raw === "bigint" ? raw : BigInt(raw);
  // Values below 10^12 are Unix seconds (covers up to year 33658); convert to ms.
  return value < 1_000_000_000_000n ? value * 1_000n : value;
}

/**
 * Verifies monotonic future Masumi payment timestamps and, for non-grandfathered
 * THIRD_PARTY coworkers, enforces the 7-day post-submitResultTime dispute floor
 * and protective upper bounds.
 */
export function assertMasumiPaymentTimestamps(params: {
  authContext: AuthenticationContext;
  network: Network;
  payByTime: bigint | number | string;
  submitResultTime: bigint | number | string;
  unlockTime: bigint | number | string;
  externalDisputeUnlockTime: bigint | number | string;
  now?: Date;
}): void {
  const nowMs = BigInt((params.now ?? new Date()).getTime());
  const payByMs = normalizeMasumiTimestampToMs(params.payByTime);
  const submitResultMs = normalizeMasumiTimestampToMs(params.submitResultTime);
  const unlockMs = normalizeMasumiTimestampToMs(params.unlockTime);
  const externalDisputeUnlockMs = normalizeMasumiTimestampToMs(
    params.externalDisputeUnlockTime,
  );

  if (nowMs >= payByMs) {
    throw unprocessableEntity("Masumi payment payByTime must be in the future");
  }
  if (
    payByMs > submitResultMs ||
    submitResultMs > unlockMs ||
    unlockMs > externalDisputeUnlockMs
  ) {
    throw unprocessableEntity(
      "Masumi payment timestamps must satisfy payByTime <= submitResultTime <= unlockTime <= externalDisputeUnlockTime",
    );
  }

  if (!isRestrictedThirdPartyCoworker(params.authContext, params.network)) {
    return;
  }

  const disputeWindowMs = unlockMs - submitResultMs;
  if (disputeWindowMs < THIRD_PARTY_MIN_MASUMI_DISPUTE_WINDOW_MS) {
    throw unprocessableEntity(
      "Third-party Masumi payments require unlockTime to be at least 7 days after submitResultTime",
      { kind: CORE_API_ERROR_KINDS.DISPUTE_WINDOW_TOO_SHORT },
    );
  }
  if (disputeWindowMs > THIRD_PARTY_MAX_MASUMI_UNLOCK_AFTER_SUBMIT_MS) {
    throw unprocessableEntity(
      "Third-party Masumi payment unlockTime exceeds the maximum allowed window (60 days after submitResultTime)",
    );
  }
  const externalDisputeDeltaMs = externalDisputeUnlockMs - unlockMs;
  if (
    externalDisputeDeltaMs >
    THIRD_PARTY_MAX_MASUMI_EXTERNAL_DISPUTE_AFTER_UNLOCK_MS
  ) {
    throw unprocessableEntity(
      "Third-party Masumi payment externalDisputeUnlockTime exceeds the maximum allowed window (30 days after unlockTime)",
    );
  }
}
