"use client";

import type { NewsletterSendingDomain } from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { resumeNewsletterSendingDomainWarmup } from "@/lib/actions/newsletter/sending-domain";
import { Hint } from "./sending-domain-hint";

// Only while a daily cap applies; the chip's tooltip explains the limit.
export function WarmupChip({
  warmup,
}: {
  warmup: NewsletterSendingDomain["warmup"];
}) {
  const t = useTranslations("App.Projects.Newsletter.SendingDomain");
  const format = useFormatter();
  return (
    <Hint hint={t("warmup.description")}>
      <Badge variant="outline" className="text-muted-foreground font-normal">
        {t("warmup.chip", {
          used: format.number(warmup.sentToday),
          cap: format.number(warmup.dailyCap ?? 0),
        })}
      </Badge>
    </Hint>
  );
}

export function WarmupPausedNotice({
  warmup,
  canManage,
  projectId,
}: {
  warmup: NewsletterSendingDomain["warmup"];
  canManage: boolean;
  projectId: string;
}) {
  const t = useTranslations("App.Projects.Newsletter.SendingDomain");
  const format = useFormatter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function handleResume() {
    setPending(true);
    setError("");
    try {
      const result = await resumeNewsletterSendingDomainWarmup({ projectId });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      toast.success(t("warmup.resumed"));
    } catch {
      setError(t("errors.generic"));
    } finally {
      setPending(false);
    }
  }

  return (
    <section
      aria-labelledby="newsletter-domain-warmup"
      className="bg-muted border-border min-w-0 space-y-2 rounded-md border p-3"
    >
      <h4 id="newsletter-domain-warmup" className="text-sm font-medium">
        {t("warmup.paused")}
      </h4>
      <p className="text-sm tabular-nums">
        {warmup.dailyCap === null
          ? t("warmup.unlimited", {
              day: warmup.day ?? 0,
              used: format.number(warmup.sentToday),
            })
          : t("warmup.progress", {
              day: warmup.day ?? 0,
              used: format.number(warmup.sentToday),
              cap: format.number(warmup.dailyCap),
            })}
      </p>
      <p className="text-sm">
        {warmup.pauseReason === "COMPLAINT_RATE"
          ? t("warmup.complaintReason")
          : t("warmup.bounceReason")}
      </p>
      <p className="text-muted-foreground text-sm text-pretty">
        {t("warmup.pausedDescription")}
      </p>
      {canManage ? (
        <Button
          type="button"
          variant="outline"
          loading={pending}
          onClick={() => void handleResume()}
        >
          {t("warmup.resume")}
        </Button>
      ) : null}
      {error ? (
        <p role="alert" className="text-semantic-destructive-label text-sm">
          {error}
        </p>
      ) : null}
    </section>
  );
}
