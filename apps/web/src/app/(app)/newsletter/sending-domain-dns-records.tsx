"use client";

import type { NewsletterDnsRecord } from "@sokosumi/core-client";
import { CircleAlert, CircleCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { CopyableValue } from "@/components/copyable-value";
import { Badge } from "@/components/ui/badge";
import { Hint, RecordHint } from "./sending-domain-hint";
import {
  HEALTH_CHIP,
  HEALTH_ROW_ORDER,
  recordHealth,
  recordPurpose,
  relativeHost,
  softBreaks,
} from "./sending-domain-records";

export function PurposeHealthRow({
  records,
}: {
  records: NewsletterDnsRecord[];
}) {
  const t = useTranslations("App.Projects.Newsletter.SendingDomain");
  if (!records.length) return null;
  return (
    <ul
      aria-label={t("records.title")}
      className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-sm"
    >
      {HEALTH_ROW_ORDER.map((purpose) => {
        const healths = records
          .filter((record) => recordPurpose(record) === purpose)
          .map(recordHealth);
        if (!healths.length) return null;
        // A purpose can span several records; it reads as its worst one.
        const health =
          (["wrongValue", "missing"] as const).find((worst) =>
            healths.includes(worst),
          ) ?? "found";
        const { icon: Icon, className } = HEALTH_CHIP[health];
        return (
          <li key={purpose} className={`flex items-center ${className}`}>
            <Hint
              // A missing DMARC record is optional, so its chip says what to do.
              hint={
                purpose === "dmarc" && health !== "found"
                  ? t("dmarc.description")
                  : t(`records.purpose.${purpose}.explanation`)
              }
              className="gap-1"
            >
              <Icon aria-hidden className="size-4 shrink-0" />
              {t(`records.purpose.${purpose}.label`)}
              <span className="sr-only">{t(`records.${health}`)}</span>
            </Hint>
          </li>
        );
      })}
    </ul>
  );
}

export function DnsRecords({
  records,
  domain,
}: {
  records: NewsletterDnsRecord[];
  domain: string;
}) {
  const t = useTranslations("App.Projects.Newsletter.SendingDomain");
  if (!records.length) return null;
  return (
    <section
      aria-label={t("records.title")}
      className="@container min-w-0 space-y-3"
    >
      <ul className="min-w-0 space-y-2">
        {records.map((record) => {
          const relativeName = relativeHost(record.name, domain);
          const purpose = recordPurpose(record);
          // Resend's "failed" cannot distinguish absent DNS from a wrong value, so unverified records show Missing
          // unless failed; failed records show Wrong value with guidance covering both possibilities.
          const found = record.status === "verified";
          return (
            <li
              key={`${record.type}:${record.name}:${record.value}`}
              className="bg-muted min-w-0 space-y-2 rounded-md p-3"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <RecordHint
                  label={t(`records.purpose.${purpose}.label`)}
                  hint={t(`records.purpose.${purpose}.explanation`)}
                  className="font-medium"
                />
                <Badge variant="outline" className="bg-background font-mono">
                  {record.type}
                </Badge>
                <Badge variant="outline" className="bg-background ms-auto">
                  {found ? (
                    <CircleCheck aria-hidden />
                  ) : (
                    <CircleAlert aria-hidden />
                  )}
                  {t(`records.${recordHealth(record)}`)}
                </Badge>
              </div>
              <dl className="min-w-0 space-y-2 text-sm">
                <RecordField
                  label={
                    relativeName !== null ? (
                      // The troubleshooting and provider tips check against this FQDN.
                      <RecordHint
                        label={t("records.relativeName")}
                        hint={`${t("records.fullName")}: ${record.name}`}
                      />
                    ) : (
                      t("records.fullName")
                    )
                  }
                  value={relativeName ?? record.name}
                />
                <RecordField
                  label={t("records.value")}
                  value={record.value}
                  truncate
                />
                {record.priority !== null ? (
                  <div className="text-muted-foreground flex gap-1 text-xs tabular-nums">
                    <dt>{t("records.priority")}</dt>
                    <dd>{record.priority}</dd>
                  </div>
                ) : null}
              </dl>
              {record.status === "failed" ? (
                <p className="text-muted-foreground text-sm text-pretty">
                  {t("records.failedDescription")}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// A short value keeps its label's line, even on a phone; a long one wraps below it.
export function RecordField({
  label,
  value,
  truncate = false,
}: {
  label: ReactNode;
  value: string;
  truncate?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 @md:grid @md:grid-cols-[8rem_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd
        className="min-w-0 flex-1 basis-40"
        title={truncate ? value : undefined}
      >
        <CopyableValue
          value={value}
          displayValue={softBreaks(value)}
          presentation="inline-code"
          truncateInline={truncate}
          copiedFeedback
          codeClassName={truncate ? undefined : "min-w-0 break-words"}
          containerClassName="bg-background justify-between rounded-md px-2"
        />
      </dd>
    </div>
  );
}
