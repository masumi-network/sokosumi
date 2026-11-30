"use client";
import type { Company } from "@sokosumi/core-client";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { coreErrorOf } from "@/app/contacts/contacts-view";
import { useFundraisingOrganization } from "@/app/fundraising/use-fundraising";
import { companyService } from "@/lib/services/company.client";
import { useScopedQuery } from "@/queries/scoped-queries";

export const COMPANY_KEY = ["company"] as const;

/** The organization whose Company this is; null while the session loads. */
export function useCompanyOrganization(): string | null {
  return useFundraisingOrganization();
}

export function useCompany(initialData: Company) {
  const organizationId = useCompanyOrganization();
  return useScopedQuery({
    scope: organizationId,
    queryKey: COMPANY_KEY,
    queryFn: () => companyService.get(),
    enabled: organizationId !== null,
    initialData,
  });
}

/**
 * Runs one write, then reloads the Company. Core's own words on a refusal
 * (a manager not on the team, a file from another workspace) reach the toast.
 */
export function useCompanyWrite() {
  const t = useTranslations("App.Company");
  const cache = useQueryClient();
  const organizationId = useCompanyOrganization();
  const [busy, setBusy] = useState(false);

  async function run<T>(write: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    try {
      const result = await write();
      await cache.invalidateQueries({
        queryKey: [organizationId, ...COMPANY_KEY],
      });
      return result;
    } catch (error) {
      toast.error(coreErrorOf(error).message ?? t("saveFailed"));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { run, busy };
}
