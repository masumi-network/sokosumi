import type { MailboxThreadEmail } from "@sokosumi/core-client";
import { Badge } from "@/components/ui/badge";

/** One email's sender mark in the thread view (spec T3): only `verified` reads as trusted. */
export function SenderCheckBadge({
  check,
  label,
}: {
  check: NonNullable<MailboxThreadEmail["senderCheck"]>;
  label: string;
}) {
  return (
    <Badge variant={check === "verified" ? "secondary" : "outline"}>
      {label}
    </Badge>
  );
}
