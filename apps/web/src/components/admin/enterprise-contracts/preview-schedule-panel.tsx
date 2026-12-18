"use client";

import type { EnterpriseContractPreview } from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ContractPeriodsTable } from "@/components/admin/enterprise-contracts/contract-periods-table";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { previewEnterpriseContractPeriodsAction } from "@/lib/actions/enterprise-contract/action";

interface PreviewSchedulePanelProps {
  contractId: string;
}

export function PreviewSchedulePanel({
  contractId,
}: PreviewSchedulePanelProps) {
  const t = useTranslations("App.Admin.EnterpriseContracts.Preview");
  const formatter = useFormatter();
  const [activatedAt, setActivatedAt] = useState("");
  const [preview, setPreview] = useState<EnterpriseContractPreview | null>(
    null,
  );
  const [isLoading, setIsLoading] = useState(false);
  const loadingRef = useRef(false);

  async function handlePreview() {
    if (loadingRef.current || isLoading) {
      return;
    }

    if (!activatedAt.trim()) {
      toast.error(t("missingDate"));
      return;
    }

    const parsedDate = new Date(activatedAt);
    if (Number.isNaN(parsedDate.getTime())) {
      toast.error(t("missingDate"));
      return;
    }

    loadingRef.current = true;
    setIsLoading(true);
    try {
      const result = await previewEnterpriseContractPeriodsAction({
        id: contractId,
        activatedAt: parsedDate.toISOString(),
      });

      if (!result.ok) {
        toast.error(result.error.message ?? t("error"));
        setPreview(null);
        return;
      }

      setPreview(result.value);
    } catch {
      toast.error(t("error"));
      setPreview(null);
    } finally {
      loadingRef.current = false;
      setIsLoading(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
          <div className="space-y-2">
            <Label htmlFor="preview-activatedAt">
              {t("activationTimeLabel")}
            </Label>
            <Input
              id="preview-activatedAt"
              type="datetime-local"
              value={activatedAt}
              onChange={(event) => setActivatedAt(event.target.value)}
              disabled={isLoading}
            />
            <p className="text-muted-foreground text-xs">
              {t("activationTimeHelper")}
            </p>
          </div>
          <Button
            type="button"
            onClick={handlePreview}
            loading={isLoading}
            disabled={!activatedAt.trim()}
          >
            {t("submit")}
          </Button>
        </div>

        {preview ? (
          <div className="space-y-3">
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-muted-foreground">{t("activatedAt")}</dt>
                <dd className="font-medium">
                  {formatter.dateTime(preview.activatedAt, "dateTimeMedium")}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("contractEnds")}</dt>
                <dd className="font-medium">
                  {formatter.dateTime(preview.endsAt, "dateTimeMedium")}
                </dd>
              </div>
            </dl>
            <ContractPeriodsTable periods={preview.periods} />
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
