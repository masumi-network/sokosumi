import { cn } from "@/lib/utils";
import type { Translate } from "./seo-alerts-cells";
import type { Severity } from "./seo-alerts-query";

const SEVERITY_DOT: Record<Severity, string> = {
  critical: "bg-destructive",
  warning: "bg-semantic-warning",
  info: "bg-muted-foreground",
};

export function SeverityLabel({
  severity,
  t,
}: {
  severity: Severity;
  t: Translate;
}) {
  return (
    <span className="inline-flex items-center gap-2">
      <span
        aria-hidden
        className={cn("size-2 shrink-0 rounded-full", SEVERITY_DOT[severity])}
      />
      {t(severity)}
    </span>
  );
}
