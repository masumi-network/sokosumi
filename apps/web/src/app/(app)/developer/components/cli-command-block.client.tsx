"use client";

import { Check, Copy } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { useClipboard } from "@/hooks/use-clipboard";
import { cn } from "@/lib/utils";

interface CliCommandBlockProps {
  command: string;
  label?: string;
  className?: string;
  /** Wrap long commands instead of scrolling, so every character stays readable. */
  wrap?: boolean;
}

export function CliCommandBlock({
  command,
  label,
  className,
  wrap = false,
}: CliCommandBlockProps) {
  const t = useTranslations("App.Developer.Cli");
  const { copied, copy } = useClipboard({
    copySuccessMessage: t("copySuccess"),
    copyErrorMessage: t("copyError"),
  });

  return (
    <div
      className={cn(
        "border-border bg-muted flex items-center gap-2 rounded-lg border py-2 pr-2 pl-3",
        className,
      )}
    >
      <div className={cn("min-w-0 flex-1", !wrap && "overflow-x-auto")}>
        <code
          className={cn(
            "text-foreground block font-mono text-xs",
            wrap ? "wrap-anywhere whitespace-pre-wrap" : "whitespace-nowrap",
          )}
        >
          <span
            aria-hidden="true"
            className="text-muted-foreground mr-2 select-none"
          >
            $
          </span>
          {command}
        </code>
      </div>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="size-10 shrink-0 md:size-8"
        onClick={() => void copy(command)}
        aria-label={label ? t("copyCommandNamed", { label }) : t("copyCommand")}
      >
        {copied ? (
          <Check className="check-pop text-foreground size-4" />
        ) : (
          <Copy className="text-muted-foreground size-4" />
        )}
      </Button>
    </div>
  );
}
