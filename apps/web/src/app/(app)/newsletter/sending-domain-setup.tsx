"use client";

import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { connectNewsletterSendingDomainWithCloudflare } from "@/lib/actions/newsletter/sending-domain";
import type { useDomainConnect } from "./use-domain-connect";

export function DiscoveryStatus({
  discovery,
}: {
  discovery: ReturnType<typeof useDomainConnect>;
}) {
  const t = useTranslations("App.Projects.Newsletter.SendingDomain");
  const { provider, isFetching, error, data, refetch } = discovery;

  // The Connect button already says it all.
  if (provider) return null;

  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
      <p role="status" className="text-muted-foreground empty:hidden">
        {isFetching
          ? t("oneClick.checking")
          : !error && data === null
            ? t("oneClick.unavailable")
            : null}
      </p>
      {error && !isFetching ? (
        <p role="alert" className="text-semantic-destructive">
          {error.message}
        </p>
      ) : null}
      {isFetching ? null : (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto p-0"
          onClick={() => void refetch()}
        >
          {t("oneClick.lookup")}
        </Button>
      )}
    </div>
  );
}

export function CloudflareOption({ projectId }: { projectId: string }) {
  const t = useTranslations("App.Projects.Newsletter.SendingDomain");
  const [apiToken, setApiToken] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      const result = await connectNewsletterSendingDomainWithCloudflare({
        projectId,
        apiToken,
      });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setApiToken("");
      toast.success(t("cloudflare.success"));
    } catch {
      setError(t("errors.generic"));
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      noValidate
      onSubmit={handleSubmit}
      className="bg-muted min-w-0 space-y-2 rounded-md p-3"
    >
      <Label htmlFor="newsletter-cloudflare-token">
        {t("cloudflare.title")}
      </Label>
      <p
        id="newsletter-cloudflare-token-hint"
        className="text-muted-foreground text-sm text-pretty"
      >
        {t("cloudflare.description")}
      </p>
      <div className="flex min-w-0 flex-wrap gap-2">
        <Input
          id="newsletter-cloudflare-token"
          name="apiToken"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={apiToken}
          onChange={(event) => setApiToken(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={
            error
              ? "newsletter-cloudflare-token-error newsletter-cloudflare-token-hint"
              : "newsletter-cloudflare-token-hint"
          }
          className="bg-background dark:bg-background min-w-0 flex-1 basis-56"
        />
        <Button type="submit" variant="outline" loading={pending}>
          {t("cloudflare.submit")}
        </Button>
      </div>
      {error ? (
        <p
          id="newsletter-cloudflare-token-error"
          role="alert"
          className="text-semantic-destructive text-sm"
        >
          {error}
        </p>
      ) : null}
    </form>
  );
}

export function ProviderTips() {
  const t = useTranslations("App.Projects.Newsletter.SendingDomain");
  return (
    <AccordionItem value="provider-tips">
      <AccordionTrigger>{t("providerTips.title")}</AccordionTrigger>
      <AccordionContent className="space-y-3">
        <p className="text-muted-foreground text-sm text-pretty">
          {t("providerTips.description")}
        </p>
        <ul className="text-muted-foreground list-disc space-y-1 ps-5 text-sm">
          <li>{t("providerTips.common.host")}</li>
          <li>{t("providerTips.common.quotes")}</li>
          <li>{t("providerTips.common.apex")}</li>
          <li>{t("providerTips.common.ttl")}</li>
        </ul>
        <Accordion type="single" collapsible>
          {[
            "godaddy",
            "namecheap",
            "squarespace",
            "porkbun",
            "ionos",
            "hostinger",
            "route53",
            "vercel",
            "cloudflare",
          ].map((provider) => (
            <AccordionItem key={provider} value={provider}>
              <AccordionTrigger>
                {t(`providerTips.providers.${provider}.name`)}
              </AccordionTrigger>
              <AccordionContent>
                <ul className="text-muted-foreground list-disc space-y-1 ps-5">
                  <li>{t(`providerTips.providers.${provider}.host`)}</li>
                  <li>{t(`providerTips.providers.${provider}.extra`)}</li>
                </ul>
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </AccordionContent>
    </AccordionItem>
  );
}
