"use client";

import { ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

import type { X402RequestSummary } from "./x402-request-summary";

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-1 text-base">
      <span className="text-muted-foreground text-sm font-medium">{label}</span>
      <div className="w-full wrap-anywhere">{children}</div>
    </div>
  );
}

export default function X402RequestView({
  summary,
}: {
  summary: X402RequestSummary;
}) {
  const t = useTranslations("Components.Jobs.JobDetails.Input");
  const { paid, technical } = summary;

  return (
    <div className="space-y-4">
      <Row label={t("x402Endpoint")}>
        <span className="font-mono text-sm">{summary.endpoint}</span>
      </Row>
      {summary.query.map((param) => (
        <Row key={param.key} label={param.key}>
          {param.value}
        </Row>
      ))}
      {summary.body !== null ? (
        <Row label={t("x402Body")}>
          <span className="font-mono text-sm">{summary.body}</span>
        </Row>
      ) : null}
      <Row label={t("x402Paid")}>
        {paid.kind === "usdc-base"
          ? t("x402PaidUsdcBase", { amount: paid.amount })
          : t("x402PaidRaw", { amount: paid.amount, asset: paid.asset })}
      </Row>

      <Collapsible className="group/tech">
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            className="text-muted-foreground h-7 gap-1 px-1 text-xs"
          >
            <ChevronRight className="size-3.5 transition-transform group-data-[state=open]/tech:rotate-90" />
            {t("x402Technical")}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-2 space-y-4">
          <Row label={t("x402PayTo")}>{technical.payTo || "-"}</Row>
          <Row label={t("x402Asset")}>{technical.asset || "-"}</Row>
          <Row label={t("x402Network")}>{technical.network || "-"}</Row>
          <pre className="bg-muted app-scrollbar max-h-64 overflow-auto rounded-md p-3 font-mono text-xs">
            {technical.rawRequest}
          </pre>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
