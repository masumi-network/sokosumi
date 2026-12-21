import type { MailboxThreadSummary } from "@sokosumi/core-client";
import { Badge } from "@/components/ui/badge";

/** The sender mark (spec T3): only `verified` reads as trusted. */
export function SenderCheckBadge({
  check,
  label,
}: {
  check: MailboxThreadSummary["senderCheck"];
  label: string;
}) {
  return (
    <Badge variant={check === "verified" ? "secondary" : "outline"}>
      {label}
    </Badge>
  );
}
