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

/**
 * The row id to write to. A member has none until something is written for
 * them; the first write makes the row and returns it.
 */
export async function ensurePersonId(
  person: Pick<Company["people"][number], "id" | "userId">,
): Promise<string> {
  if (person.id) return person.id;
  if (!person.userId) throw new Error("A person needs a row or an account");
  const row = await companyService.addPerson({ userId: person.userId });
  if (!row.id) throw new Error("Core returned a row without an id");
  return row.id;
}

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
