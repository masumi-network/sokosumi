import type { EnterpriseContractStatus } from "@sokosumi/core-client";
import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ContractsTable } from "@/components/admin/enterprise-contracts/contracts-table";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { listEnterpriseContractsAction } from "@/lib/actions/enterprise-contract/action";
import { adminOrganizationService } from "@/lib/services/admin-organization.service";
import { cn } from "@/lib/utils";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Admin.EnterpriseContracts");

  return {
    title: t("title"),
    description: t("description"),
  };
}

interface EnterpriseContractsPageProps {
  searchParams: Promise<{
    organizationSlug?: string;
    status?: string;
  }>;
}

function isEnterpriseContractStatus(
  value: string | undefined,
): value is EnterpriseContractStatus {
  return (
    value === "draft" ||
    value === "active" ||
    value === "completed" ||
    value === "canceled"
  );
}

async function EnterpriseContractsContent({
  searchParams,
}: EnterpriseContractsPageProps) {
  const t = await getTranslations("App.Admin.EnterpriseContracts");
  const params = await searchParams;
  const organizationSlug = params.organizationSlug?.trim() ?? "";
  const status = isEnterpriseContractStatus(params.status)
    ? params.status
    : undefined;

  const [result, initialFilterOrganization] = await Promise.all([
    listEnterpriseContractsAction({
      organizationSlug: organizationSlug || undefined,
      status,
    }),
    organizationSlug
      ? adminOrganizationService.getOrganizationOptionBySlug(organizationSlug)
      : Promise.resolve(null),
  ]);

  if (!result.ok) {
    return (
      <p className="text-destructive text-sm">
        {result.error.message ?? t("loadFailed")}
      </p>
    );
  }

  return (
    <ContractsTable
      contracts={result.value}
      initialFilterOrganization={initialFilterOrganization}
    />
  );
}

export default async function EnterpriseContractsPage(
  props: EnterpriseContractsPageProps,
) {
  const t = await getTranslations("App.Admin.EnterpriseContracts");

  return (
    <div className="min-h-full w-full">
      <div className="w-full space-y-8 py-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight">
              {t("title")}
            </h1>
            <p className="text-muted-foreground text-sm">{t("description")}</p>
          </div>
          <Button asChild>
            <Link href="/admin/enterprise-contracts/new">
              {t("newContract")}
            </Link>
          </Button>
        </div>

        <Suspense
          fallback={
            <div
              aria-busy="true"
              aria-live="polite"
              role="status"
              className={cn(HOLDER_CLASS, "flex flex-col gap-2")}
            >
              <span className="sr-only">{t("loading")}</span>
              {Array.from({ length: 4 }, (_, index) => (
                <div
                  key={index}
                  aria-hidden
                  className={cn(
                    HOLDER_ITEM_CLASS,
                    "flex items-center justify-between gap-4 p-3",
                  )}
                >
                  <div className="min-w-0 flex-1 space-y-2">
                    <Skeleton className="h-4 w-44 max-w-full" />
                    <Skeleton className="h-3 w-28 max-w-full" />
                  </div>
                  <Skeleton className="h-5 w-20 shrink-0" />
                </div>
              ))}
            </div>
          }
        >
          <EnterpriseContractsContent searchParams={props.searchParams} />
        </Suspense>
      </div>
    </div>
  );
}
