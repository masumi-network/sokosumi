"use client";

import { Check, Copy } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { MiddleTruncate } from "@/components/middle-truncate";
import { Button } from "@/components/ui/button";
import { useClipboard } from "@/hooks/use-clipboard";
import { cn } from "@/lib/utils";

export interface CopyableValueProps {
  value: string | null;
  /** When true, swaps the copy icon for a checkmark briefly after a successful copy. */
  copiedFeedback?: boolean;
  /**
   * `middle-truncate` matches long hashes; `inline-code` uses a monospace line
   * with optional end-ellipsis (see `truncateInline`).
   */
  presentation?: "middle-truncate" | "inline-code";
  /** Only applies when `presentation` is `inline-code`. */
  truncateInline?: boolean;
  /** Only applies when `presentation` is `inline-code`; copying still uses `value`. */
  displayValue?: ReactNode;
  codeClassName?: string;
  buttonClassName?: string;
  containerClassName?: string;
}

export function CopyableValue({
  value,
  copiedFeedback = false,
  presentation = "middle-truncate",
  truncateInline = true,
  displayValue,
  codeClassName,
  buttonClassName,
  containerClassName,
}: CopyableValueProps) {
  const t = useTranslations("Components.HashValue");
  const { copied, copy } = useClipboard({
    copySuccessMessage: t("copySuccess"),
    copyErrorMessage: t("copyError"),
  });

  if (!value) return <span>{"-"}</span>;

  const showCheckIcon = copiedFeedback && copied;

  const valueNode =
    presentation === "middle-truncate" ? (
      <MiddleTruncate text={value} />
    ) : (
      <code
        className={cn(
          "font-mono text-xs text-foreground sm:text-sm",
          truncateInline &&
            "min-w-0 overflow-hidden text-ellipsis whitespace-nowrap",
          codeClassName,
        )}
      >
        {displayValue ?? value}
      </code>
    );

  const icon = showCheckIcon ? (
    <Check className="check-pop text-foreground size-4" />
  ) : (
    <Copy className="size-4" />
  );

  return (
    <div
      className={cn(
        "flex min-w-0 items-center",
        presentation === "inline-code" && "gap-1.5",
        containerClassName,
      )}
    >
      {valueNode}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={() => void copy(value)}
        className={cn(
          "text-muted-foreground shrink-0",
          presentation === "inline-code" && "hit-area size-8",
          buttonClassName,
        )}
        title={t("copy")}
        aria-label={t("copy")}
      >
        {icon}
      </Button>
    </div>
  );
}
