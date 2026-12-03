import type { NewsletterDnsRecord } from "@sokosumi/core-client";
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleDotDashed,
  Clock,
} from "lucide-react";
import { createElement, Fragment } from "react";

// Status chips are neutral; the glyph and the word carry the state.
// Verified alone fills green: success is the one state worth celebrating.
export const STATUS_ICON = {
  PENDING: Clock,
  PARTIAL: CircleDotDashed,
  VERIFIED: CircleCheck,
  FAILED: CircleAlert,
} as const;

export type RecordPurpose = "dkim" | "spf" | "bounce" | "dmarc" | "other";

export function recordPurpose(record: NewsletterDnsRecord): RecordPurpose {
  if (record.record === "DKIM") return "dkim";
  if (record.record === "DMARC") return "dmarc";
  // Resend files the return path under SPF as an MX or a CNAME; only TXT is SPF.
  if (record.record === "SPF") return record.type === "TXT" ? "spf" : "bounce";
  return "other";
}

export type RecordHealth = "found" | "missing" | "wrongValue";

export const HEALTH_CHIP = {
  found: { icon: CircleCheck, className: "text-foreground" },
  missing: { icon: CircleDashed, className: "text-muted-foreground" },
  wrongValue: { icon: CircleAlert, className: "text-semantic-destructive" },
} as const;

export const HEALTH_ROW_ORDER: RecordPurpose[] = [
  "dkim",
  "bounce",
  "spf",
  "dmarc",
  "other",
];

export function recordHealth(record: NewsletterDnsRecord): RecordHealth {
  if (record.status === "verified") return "found";
  return record.status === "failed" ? "wrongValue" : "missing";
}

export function requiredRecordCounts(records: NewsletterDnsRecord[]) {
  // DMARC is a suggestion: verification does not wait for it.
  const required = records.filter((record) => record.record !== "DMARC");
  return {
    found: required.filter((record) => record.status === "verified").length,
    total: required.length,
  };
}

// Client-safe counterpart of Core's relativeHost; no DNS lookup is needed here.
export function relativeHost(fqdn: string, domain: string): string | null {
  const host = fqdn.toLowerCase().replace(/\.$/, "");
  const zone = domain.toLowerCase().replace(/\.$/, "");
  if (host === zone) return "@";
  return host.endsWith(`.${zone}`) ? host.slice(0, -zone.length - 1) : null;
}

// <wbr> after dots: long hosts wrap between labels, and copying keeps the exact value.
export function softBreaks(value: string) {
  return createElement(
    Fragment,
    null,
    ...value
      .split(/(?<=[.@])/)
      .flatMap((part, index) =>
        index ? [createElement("wbr"), part] : [part],
      ),
  );
}
