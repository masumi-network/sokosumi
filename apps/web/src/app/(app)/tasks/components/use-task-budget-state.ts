"use client";

import { useState } from "react";
import type { CoworkerOption } from "@/lib/types/coworker";

export interface TaskBudgetState {
  isThirdPartyCoworker: boolean;
  suggestedCapCredits: number | null;
  maxCreditsInput: string;
  setMaxCreditsInput: (value: string) => void;
  autoApproveSpendWithinCap: boolean;
  setAutoApproveSpendWithinCap: (value: boolean) => void;
  resolveSubmitFields: () => {
    maxCredits?: number | null;
    autoApproveSpendWithinCap?: boolean;
  };
}

export function isRestrictedThirdPartyOption(
  option: CoworkerOption | undefined,
): boolean {
  return Boolean(
    option &&
      option.kind === "coworker" &&
      option.vendor.trustTier === "THIRD_PARTY" &&
      !option.legacyUnrestricted,
  );
}

/**
 * Manages optional per-Task credit cap and auto-approve opt-in when creating a
 * Task for a third-party Coworker, prefilling Core's smart +25% suggestion.
 */
export function useTaskBudgetState(
  selectedOption: CoworkerOption | undefined,
): TaskBudgetState {
  const isThirdPartyCoworker = isRestrictedThirdPartyOption(selectedOption);
  const optionKey = selectedOption?.id ?? "";
  const suggestedCapCredits = isThirdPartyCoworker
    ? (selectedOption?.suggestedTaskMaxCredits ??
      selectedOption?.workspaceGrant?.defaultTaskMaxCredits ??
      10)
    : null;

  const [overrideByOption, setOverrideByOption] = useState<{
    optionKey: string;
    maxCreditsInput: string;
    autoApproveSpendWithinCap: boolean;
  } | null>(null);

  const activeOverride =
    overrideByOption?.optionKey === optionKey ? overrideByOption : null;
  const maxCreditsInput =
    activeOverride?.maxCreditsInput ??
    (suggestedCapCredits !== null ? String(suggestedCapCredits) : "");
  const autoApproveSpendWithinCap =
    activeOverride?.autoApproveSpendWithinCap ?? false;

  function setMaxCreditsInput(value: string) {
    setOverrideByOption({
      optionKey,
      maxCreditsInput: value,
      autoApproveSpendWithinCap,
    });
  }

  function setAutoApproveSpendWithinCap(value: boolean) {
    setOverrideByOption({
      optionKey,
      maxCreditsInput,
      autoApproveSpendWithinCap: value,
    });
  }

  function resolveSubmitFields(): {
    maxCredits?: number | null;
    autoApproveSpendWithinCap?: boolean;
  } {
    if (!isThirdPartyCoworker) {
      return {};
    }
    const trimmed = maxCreditsInput.trim();
    const parsed = trimmed ? Number.parseFloat(trimmed) : null;
    const maxCredits =
      parsed !== null && Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    return {
      ...(maxCredits !== null ? { maxCredits } : {}),
      ...(autoApproveSpendWithinCap && maxCredits !== null
        ? { autoApproveSpendWithinCap: true }
        : {}),
    };
  }

  return {
    isThirdPartyCoworker,
    suggestedCapCredits,
    maxCreditsInput,
    setMaxCreditsInput,
    autoApproveSpendWithinCap,
    setAutoApproveSpendWithinCap,
    resolveSubmitFields,
  };
}
