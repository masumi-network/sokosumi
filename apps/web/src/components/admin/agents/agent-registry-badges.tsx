"use client";

import {
  type AgentEntryType,
  type AgentStatus,
  PaymentType,
} from "@sokosumi/core-client";
import { resolveIpfsOrHttpUrl } from "@sokosumi/utils";
import { Bot } from "lucide-react";
import { useTranslations } from "next-intl";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const STATUS_DOT_CLASS: Record<AgentStatus, string> = {
  ONLINE: "bg-status-success",
  OFFLINE: "bg-status-done",
  DEREGISTERED: "bg-status-warning",
  INVALID: "bg-status-destructive",
};

export function AgentTypeBadge({ type }: { type: AgentEntryType }) {
  const t = useTranslations("App.Admin.Agents.Registry");
  return <Badge variant="muted">{t(`type.${type}`)}</Badge>;
}

export function AgentRegistrationLabel({
  paymentType,
}: {
  paymentType: PaymentType;
}) {
  const t = useTranslations("App.Admin.Agents.Registry");
  const registered =
    paymentType === PaymentType.WEB3_CARDANO_V1 ||
    paymentType === PaymentType.WEB3_CARDANO_V2;
  return (
    <span
      className={cn(
        "text-sm whitespace-nowrap",
        !registered && "text-muted-foreground",
      )}
    >
      {t(`registration.${paymentType}`)}
    </span>
  );
}

export function AgentStatusBadge({ status }: { status: AgentStatus }) {
  const t = useTranslations("App.Admin.Agents.Registry");
  return (
    <Badge variant="outline">
      <span
        aria-hidden
        className={cn("size-1.5 rounded-full", STATUS_DOT_CLASS[status])}
      />
      {t(`status.${status}`)}
    </Badge>
  );
}

/**
 * Image URLs come from untrusted registry metadata or a half-typed form field.
 * Resolve IPFS values to the gateway and keep only absolute http(s) URLs, so a
 * relative path or a partial keystroke never fires a same-origin request.
 */
export function toSafeImageUrl(
  value: string | null | undefined,
): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(resolveIpfsOrHttpUrl(value));
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Square agent art, shown whole. An empty or broken URL shows the Bot glyph,
 * because AvatarImage renders only after the image has loaded.
 */
export function AgentImage({
  src,
  alt,
  className,
}: {
  src: string | null | undefined;
  alt: string;
  className?: string;
}) {
  return (
    <Avatar
      className={cn("bg-muted border-border rounded-md border", className)}
    >
      <AvatarImage
        src={toSafeImageUrl(src)}
        alt={alt}
        referrerPolicy="no-referrer"
        className="object-contain"
      />
      <AvatarFallback className="text-muted-foreground flex rounded-none size-full items-center justify-center">
        <Bot strokeWidth={1.5} aria-hidden className="size-1/2" />
      </AvatarFallback>
    </Avatar>
  );
}
