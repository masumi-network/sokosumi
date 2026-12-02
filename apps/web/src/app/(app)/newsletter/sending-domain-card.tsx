"use client";

import type {
  NewsletterSendingDomain,
  NewsletterSendingDomainState,
} from "@sokosumi/core-client";
import { ChevronDown, ExternalLink } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { checkNewsletterSendingDomain } from "@/lib/actions/newsletter/sending-domain";
import {
  AddDomainForm,
  FallbackNote,
  RemoveDomainButton,
} from "./sending-domain-actions";
import { DnsRecords, PurposeHealthRow } from "./sending-domain-dns-records";
import { Hint, RecordHint } from "./sending-domain-hint";
import {
  requiredRecordCounts,
  STATUS_ICON,
  softBreaks,
} from "./sending-domain-records";
import {
  CloudflareOption,
  DiscoveryStatus,
  ProviderTips,
} from "./sending-domain-setup";
import { WarmupChip, WarmupPausedNotice } from "./sending-domain-warmup";
import { useDomainConnect } from "./use-domain-connect";

interface SendingDomainCardProps {
  state: NewsletterSendingDomainState;
  projectId: string;
}

/**
 * This project's own From address. Project members can connect and manage
 * its sending domain from the newsletter settings.
 */
export function SendingDomainCard({
  state,
  projectId,
}: SendingDomainCardProps) {
  const t = useTranslations("App.Projects.Newsletter.SendingDomain");
  const { sendingDomain, canManage, fallbackAvailable } = state;

  return (
    <section aria-labelledby="newsletter-sending-domain">
      <Card>
        <CardHeader>
          <CardTitle>
            <h3 id="newsletter-sending-domain">{t("title")}</h3>
          </CardTitle>
          {sendingDomain ? null : (
            <CardDescription>{t("description")}</CardDescription>
          )}
        </CardHeader>
        <CardContent className="min-w-0 space-y-6">
          {sendingDomain ? (
            <ConnectedDomain
              key={sendingDomain.id}
              domain={sendingDomain}
              canManage={canManage}
              fallbackAvailable={fallbackAvailable}
              projectId={projectId}
            />
          ) : canManage ? (
            <AddDomainForm
              fallbackAvailable={fallbackAvailable}
              projectId={projectId}
            />
          ) : (
            <FallbackNote fallbackAvailable={fallbackAvailable} />
          )}
        </CardContent>
      </Card>
    </section>
  );
}

interface ConnectedDomainProps {
  domain: NewsletterSendingDomain;
  canManage: boolean;
  fallbackAvailable: boolean;
  projectId: string;
}

function ConnectedDomain({
  domain,
  canManage,
  fallbackAvailable,
  projectId,
}: ConnectedDomainProps) {
  const t = useTranslations("App.Projects.Newsletter.SendingDomain");
  const format = useFormatter();
  const [checking, setChecking] = useState(false);
  const [hasChecked, setHasChecked] = useState(false);
  const [recordsOverride, setRecordsOverride] = useState<boolean | null>(null);
  const verified = domain.status === "VERIFIED";
  const paused = Boolean(domain.warmup.pausedAt);
  // Core lists a suggested DMARC record only while the domain lacks a policy.
  const dmarcMissing = domain.dnsRecords.some(
    (record) => record.record === "DMARC" && record.status !== "verified",
  );
  const needsDns = !verified || dmarcMissing;
  const recordCounts = requiredRecordCounts(domain.dnsRecords);
  const displayStatus =
    domain.status === "PENDING" &&
    recordCounts.found > 0 &&
    recordCounts.found < recordCounts.total
      ? "PARTIAL"
      : domain.status;
  const StatusIcon = STATUS_ICON[displayStatus];
  const discovery = useDomainConnect(projectId, domain, canManage && needsDns);
  const { provider } = discovery;
  // Failed points at the records; otherwise they wait until asked for.
  const recordsOpen = recordsOverride ?? domain.status === "FAILED";
  const warming =
    verified &&
    !paused &&
    Boolean(domain.warmup.startedAt) &&
    domain.warmup.dailyCap !== null;
  const statusHint = [
    !verified && !paused
      ? t(fallbackAvailable ? "fallback" : "noFallback")
      : null,
    domain.lastCheckedAt
      ? t("lastChecked", {
          time: format.dateTime(
            new Date(domain.lastCheckedAt),
            "dateTimeMedium",
          ),
        })
      : null,
  ]
    .filter(Boolean)
    .join(" ");
  const statusBadge = (
    <Badge
      className={
        verified
          ? "bg-semantic-success text-semantic-success-foreground border-transparent"
          : "border-border bg-muted text-foreground"
      }
    >
      <StatusIcon aria-hidden />
      {t(`status.${displayStatus}`)}
    </Badge>
  );

  async function handleCheck() {
    setChecking(true);
    try {
      const result = await checkNewsletterSendingDomain({ projectId });
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      setHasChecked(true);
      if (result.value.status === "VERIFIED") {
        toast.success(t("verifiedToast"));
      } else {
        // The toast points at each record's status, so show them.
        setRecordsOverride(true);
        toast.info(t("checked", requiredRecordCounts(result.value.dnsRecords)));
      }
    } catch {
      toast.error(t("errors.generic"));
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="min-w-0 space-y-4">
      <div className="min-w-0 space-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 font-mono text-base font-medium break-words">
            {softBreaks(domain.fromAddress)}
          </span>
          {statusHint ? (
            <Hint hint={statusHint}>{statusBadge}</Hint>
          ) : (
            statusBadge
          )}
          {warming ? <WarmupChip warmup={domain.warmup} /> : null}
        </div>
        {domain.status === "FAILED" && domain.failureReason ? (
          <p
            role="status"
            className="text-semantic-destructive text-sm break-words"
          >
            {domain.failureReason}
          </p>
        ) : null}
        {domain.status === "FAILED" ? (
          canManage ? (
            <p className="text-muted-foreground text-sm text-pretty">
              {t("statusDetail.FAILED")}
            </p>
          ) : null
        ) : !verified && recordCounts.total ? (
          <p className="text-muted-foreground text-sm tabular-nums">
            {t("recordsFound", recordCounts)}
          </p>
        ) : null}
        {verified ? null : <PurposeHealthRow records={domain.dnsRecords} />}
        {verified && dmarcMissing ? (
          <RecordHint
            label={t("dmarc.title")}
            hint={t("dmarc.description")}
            className="text-muted-foreground text-sm"
          />
        ) : null}
      </div>

      {paused ? (
        <WarmupPausedNotice
          warmup={domain.warmup}
          canManage={canManage}
          projectId={projectId}
        />
      ) : null}

      <Collapsible
        open={recordsOpen}
        onOpenChange={setRecordsOverride}
        className="min-w-0 space-y-4"
      >
        {canManage && !verified ? (
          <DiscoveryStatus discovery={discovery} />
        ) : null}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {canManage && needsDns ? (
            <>
              {provider ? (
                <Button asChild variant={verified ? "outline" : "primary"}>
                  {/* Domain Connect's synchronous flow returns here when done. */}
                  <a href={provider.applyUrl} rel="noopener noreferrer">
                    {t("oneClick.connect", { provider: provider.providerName })}
                    <ExternalLink aria-hidden />
                  </a>
                </Button>
              ) : null}
              <Button
                type="button"
                variant={provider || verified ? "outline" : "primary"}
                loading={checking}
                onClick={() => void handleCheck()}
              >
                {domain.lastCheckedAt || hasChecked
                  ? t("checkAgain")
                  : t("verifyRecords")}
              </Button>
            </>
          ) : null}
          {domain.dnsRecords.length ? (
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                className="[&[data-state=open]>svg]:rotate-180"
              >
                {canManage && needsDns
                  ? t("manual.action")
                  : t("records.title")}
                <ChevronDown aria-hidden />
              </Button>
            </CollapsibleTrigger>
          ) : null}
          {canManage ? (
            <div className="ms-auto">
              <RemoveDomainButton
                domain={domain.domain}
                projectId={projectId}
              />
            </div>
          ) : null}
        </div>

        <CollapsibleContent className="min-w-0 space-y-4">
          <DnsRecords records={domain.dnsRecords} domain={domain.domain} />
          {needsDns ? (
            <Accordion type="single" collapsible>
              {domain.dnsRecords.some(
                (record) => record.status !== "verified",
              ) ? (
                <AccordionItem value="troubleshooting">
                  <AccordionTrigger>
                    {t("troubleshooting.title")}
                  </AccordionTrigger>
                  <AccordionContent>
                    <ul className="text-muted-foreground list-disc space-y-1 ps-5 text-sm">
                      <li>{t("troubleshooting.host")}</li>
                      <li>{t("troubleshooting.quotes")}</li>
                      <li>{t("troubleshooting.propagation")}</li>
                    </ul>
                  </AccordionContent>
                </AccordionItem>
              ) : null}
              <ProviderTips />
              {canManage ? (
                <AccordionItem value="cloudflare">
                  <AccordionTrigger>
                    {t("cloudflare.advanced")}
                  </AccordionTrigger>
                  <AccordionContent>
                    <CloudflareOption projectId={projectId} />
                  </AccordionContent>
                </AccordionItem>
              ) : null}
            </Accordion>
          ) : null}
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
