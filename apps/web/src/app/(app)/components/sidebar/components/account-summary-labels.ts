import { POPOVER_ROW_CLASS } from "@/components/ui/popover-row-classes";
import { cn } from "@/lib/utils";
import { formatCreditsForDisplay } from "@/lib/utils/credits";

export const ACCOUNT_SUMMARY_POPOVER_CONTENT_CLASS =
  "app-scrollbar bg-popover text-popover-foreground max-h-(--radix-popover-content-available-height) w-64 overflow-y-auto overscroll-contain rounded-xl border p-3 shadow-md";

/**
 * A row of the account menu, on a ghost `Button`. Callers name its height and
 * wrap the rows in `ACCOUNT_MENU_ROWS_CLASS`.
 */
export const ACCOUNT_MENU_ROW_CLASS = cn(
  POPOVER_ROW_CLASS,
  "[&_svg]:text-muted-foreground w-full justify-start gap-2 px-2 font-normal has-[>svg]:px-2",
);

/**
 * The list around account menu rows. It reaches out by the rows' 8px inline
 * padding, so each row's icon sits on the edge the name, credits and button
 * above share, and the hover fill keeps a 4px inset from the popover border.
 * (A `<button>` does not stretch into negative margins, so the list moves.)
 */
export const ACCOUNT_MENU_ROWS_CLASS = "-mx-2";

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

export type CreditRenewalKind =
  | { kind: "expired" }
  | { kind: "today" }
  | { kind: "inDays"; days: number };

export function resolveCreditRenewalKind(
  subscriptionPeriodEndMs: number | null,
  currentTimestampMs: number,
): CreditRenewalKind | null {
  if (subscriptionPeriodEndMs === null || currentTimestampMs <= 0) {
    return null;
  }

  const remainingMs = subscriptionPeriodEndMs - currentTimestampMs;
  if (remainingMs < 0) {
    return { kind: "expired" };
  }
  if (remainingMs < MILLISECONDS_PER_DAY) {
    return { kind: "today" };
  }

  return {
    kind: "inDays",
    days: Math.ceil(remainingMs / MILLISECONDS_PER_DAY),
  };
}

export function resolveAccountCreditsLabel(
  totalCredits: number | null,
  formatBalanceLabel: (credits: number) => string,
): string | null {
  if (totalCredits === null) {
    return null;
  }

  return formatBalanceLabel(formatCreditsForDisplay(totalCredits));
}

export function resolveAccountSummaryLabel({
  planName,
  creditsLabel,
  planAndCredits,
  detailsUnavailable,
}: {
  planName: string | null;
  creditsLabel: string | null;
  planAndCredits: (plan: string, credits: string) => string;
  detailsUnavailable: string;
}): string {
  if (planName !== null && creditsLabel !== null) {
    return planAndCredits(planName, creditsLabel);
  }

  return creditsLabel ?? planName ?? detailsUnavailable;
}

export function isLowCreditsBalance(
  totalCredits: number | null,
  lowCreditsThreshold: number,
): boolean {
  if (totalCredits === null) {
    return false;
  }

  const displayTotal = formatCreditsForDisplay(totalCredits);
  return displayTotal > 0 && displayTotal < lowCreditsThreshold;
}
