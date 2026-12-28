import type { EnterpriseContract } from "@sokosumi/core-client";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { ActivateContractDialog } from "@/components/admin/enterprise-contracts/activate-contract-dialog";
import { CancelContractDialog } from "@/components/admin/enterprise-contracts/cancel-contract-dialog";
import { ChangeCreditsPerMonthDialog } from "@/components/admin/enterprise-contracts/change-credits-per-month-dialog";
import { ContractPeriodsTable } from "@/components/admin/enterprise-contracts/contract-periods-table";
import { ContractStatusBadge } from "@/components/admin/enterprise-contracts/contract-status-badge";
import { PreviewSchedulePanel } from "@/components/admin/enterprise-contracts/preview-schedule-panel";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { formatCreditsForDisplay } from "@/lib/utils/credits";

function formatDateTime(
  formatter: Awaited<ReturnType<typeof getFormatter>>,
  value: Date | null,
): string {
  if (!value) return "—";
  return formatter.dateTime(value, "dateTimeMedium");
}

function formatOneTimeExpiresAt(
  formatter: Awaited<ReturnType<typeof getFormatter>>,
  contract: Pick<EnterpriseContract, "oneTimeCredits" | "oneTimeExpiresAt">,
  noExpiryLabel: string,
): string {
  if (contract.oneTimeCredits == null || contract.oneTimeCredits <= 0) {
    return "—";
  }

  if (!contract.oneTimeExpiresAt) {
    return noExpiryLabel;
  }

  return formatter.dateTime(contract.oneTimeExpiresAt, "dateTimeMedium");
}

interface ContractDetailProps {
  contract: EnterpriseContract;
}

export async function ContractDetail({ contract }: ContractDetailProps) {
  const t = await getTranslations("App.Admin.EnterpriseContracts.Detail");
  const formatter = await getFormatter();
  const isDraft = contract.status === "draft";
  const isActive = contract.status === "active";
  const hasActions = isDraft || isActive;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">
              {contract.organizationSlug}
            </h1>
            <ContractStatusBadge status={contract.status} />
          </div>
          <p className="text-muted-foreground text-sm font-mono">
            {contract.id}
          </p>
        </div>
        {hasActions ? (
          <div className="flex flex-wrap gap-2">
            {isDraft ? (
              <>
                <Button variant="outline" asChild>
                  <Link
                    href={`/admin/enterprise-contracts/${contract.id}/edit`}
                  >
                    {t("editDraft")}
                  </Link>
                </Button>
                <ActivateContractDialog contractId={contract.id} />
              </>
            ) : null}
            {isActive ? (
              <>
                <ChangeCreditsPerMonthDialog
                  contractId={contract.id}
                  creditsPerMonth={contract.creditsPerMonth}
                />
                <CancelContractDialog contractId={contract.id} />
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("contractDetails")}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 text-sm sm:grid-cols-2">
            <div className="space-y-1">
              <dt className="text-muted-foreground">{t("creditsPerMonth")}</dt>
              <dd className="font-medium tabular-nums">
                {t("creditsAmount", {
                  credits: formatter.number(
                    formatCreditsForDisplay(contract.creditsPerMonth),
                  ),
                })}
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-muted-foreground">{t("seats")}</dt>
              <dd className="font-medium tabular-nums">{contract.seats}</dd>
            </div>
            <div className="space-y-1">
              <dt className="text-muted-foreground">{t("periods")}</dt>
              <dd className="font-medium tabular-nums">{contract.periods}</dd>
            </div>
            <div className="space-y-1">
              <dt className="text-muted-foreground">{t("oneTimeCredits")}</dt>
              <dd className="font-medium tabular-nums">
                {contract.oneTimeCredits == null
                  ? "—"
                  : t("creditsAmount", {
                      credits: formatter.number(
                        formatCreditsForDisplay(contract.oneTimeCredits),
                      ),
                    })}
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-muted-foreground">{t("oneTimeExpires")}</dt>
              <dd className="font-medium">
                {formatOneTimeExpiresAt(formatter, contract, t("noExpiry"))}
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-muted-foreground">{t("paymentReference")}</dt>
              <dd className="font-medium">
                {contract.paymentReference ?? "—"}
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-muted-foreground">
                {t("externalReference")}
              </dt>
              <dd className="font-medium">
                {contract.externalReference ?? "—"}
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-muted-foreground">{t("activatedAt")}</dt>
              <dd className="font-medium">
                {formatDateTime(formatter, contract.activatedAt)}
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-muted-foreground">{t("canceledAt")}</dt>
              <dd className="font-medium">
                {formatDateTime(formatter, contract.canceledAt)}
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-muted-foreground">{t("contractEnds")}</dt>
              <dd className="font-medium">
                {formatDateTime(formatter, contract.endsAt)}
              </dd>
            </div>
            <div className="space-y-1 sm:col-span-2">
              <dt className="text-muted-foreground">{t("notes")}</dt>
              <dd className="font-medium whitespace-pre-wrap">
                {contract.notes ?? "—"}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      {isDraft ? <PreviewSchedulePanel contractId={contract.id} /> : null}

      <Card>
        <CardHeader>
          <CardTitle>{t("materializedPeriods")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Separator />
          <ContractPeriodsTable
            periods={contract.contractPeriods ?? []}
            showStatus
          />
        </CardContent>
      </Card>
    </div>
  );
}
