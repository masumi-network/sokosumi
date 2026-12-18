import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { ContractForm } from "@/components/admin/enterprise-contracts/contract-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Admin.EnterpriseContracts.New");

  return {
    title: t("title"),
    description: t("metaDescription"),
  };
}

export default async function NewEnterpriseContractPage() {
  const t = await getTranslations("App.Admin.EnterpriseContracts");

  return (
    <div className="min-h-full w-full">
      <div className="w-full space-y-6 py-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight">
              {t("New.title")}
            </h1>
            <p className="text-muted-foreground text-sm">
              {t("New.description")}
            </p>
          </div>
          <Button variant="outline" asChild>
            <Link href="/admin/enterprise-contracts">{t("backToList")}</Link>
          </Button>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>{t("New.draftDetails")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ContractForm mode="create" initialOrganization={null} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
