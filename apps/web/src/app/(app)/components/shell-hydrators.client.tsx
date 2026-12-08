"use client";

import type { AccountNotice } from "@/app/components/account-notice-state";
import { useAccountNoticeHydrate } from "@/hooks/effects/use-account-notice-hydrate";

interface AccountNoticeHydratorProps {
  accountNotice: AccountNotice | null;
}

export function AccountNoticeHydrator({
  accountNotice,
}: AccountNoticeHydratorProps) {
  useAccountNoticeHydrate(accountNotice);

  return null;
}
