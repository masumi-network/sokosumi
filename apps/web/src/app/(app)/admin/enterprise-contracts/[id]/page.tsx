import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { ContractDetail } from "@/components/admin/enterprise-contracts/contract-detail";
import { ContractLoadError } from "@/components/admin/enterprise-contracts/contract-load-error";
import { Button } from "@/components/ui/button";
import { getEnterpriseContractAction } from "@/lib/actions/enterprise-contract/action";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Admin.EnterpriseContracts.Detail");

  return {
    title: t("metaTitle"),
    description: t("metaDescription"),
  };
}

interface EnterpriseContractDetailPageProps {
  params: Promise<{ id: string }>;
}

export default async function EnterpriseContractDetailPage({
  params,
}: EnterpriseContractDetailPageProps) {
  const [{ id }, t] = await Promise.all([
    params,
    getTranslations("App.Admin.EnterpriseContracts"),
  ]);
  const result = await getEnterpriseContractAction({ id });

  if (!result.ok) {
    if (result.error.code === CommonErrorCode.NOT_FOUND) {
      notFound();
    }

    return (
      <div className="min-h-full w-full">
        <div className="w-full space-y-6 py-2">
          <Button variant="outline" asChild>
            <Link href="/admin/enterprise-contracts">{t("backToList")}</Link>
          </Button>
          <ContractLoadError message={result.error.message} />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full w-full">
      <div className="w-full space-y-6 py-2">
        <Button variant="outline" asChild>
          <Link href="/admin/enterprise-contracts">{t("backToList")}</Link>
        </Button>
        <ContractDetail contract={result.value} />
      </div>
    </div>
  );
}
