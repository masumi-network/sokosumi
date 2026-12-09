"use client";

import { Check, Copy } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useClipboard } from "@/hooks/use-clipboard";

import { ApiKeyTryIt } from "./api-key-try-it";
import type { ApiKeySuccessDisplayProps } from "./types";

export function ApiKeySuccessDisplay({
  apiKey,
  onClose,
  testApiKey,
}: ApiKeySuccessDisplayProps) {
  const t = useTranslations("App.Account.ApiKeys");
  const { copied, copy } = useClipboard({
    copySuccessMessage: t("Messages.copySuccess"),
    copyErrorMessage: t("Messages.copyError"),
  });

  const handleCopy = async () => {
    await copy(apiKey);
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("CreateDialog.CreatedSuccess.title")}</DialogTitle>
        <DialogDescription>
          {t("CreateDialog.CreatedSuccess.description")}
        </DialogDescription>
      </DialogHeader>

      {/* min-w-0: the dialog is a grid, and long commands must scroll inside their row, not widen it. */}
      <div className="min-w-0 space-y-4">
        <div className="rounded-md py-4">
          <button
            onClick={handleCopy}
            className="bg-muted press hover:bg-senary group relative block w-full cursor-pointer rounded px-[1rem] py-[1rem] text-left transition-colors"
          >
            <div className="flex items-center justify-between">
              <code className="pr-2 font-mono text-sm break-all">{apiKey}</code>
              {copied ? (
                <Check className="check-pop text-foreground size-4 flex-shrink-0" />
              ) : (
                <Copy className="text-muted-foreground group-hover:text-foreground size-4 flex-shrink-0 transition-colors" />
              )}
            </div>
          </button>
        </div>

        {testApiKey ? (
          <ApiKeyTryIt apiKey={apiKey} testApiKey={testApiKey} />
        ) : null}

        <DialogFooter>
          <Button onClick={onClose}>
            {t("CreateDialog.CreatedSuccess.doneButton")}
          </Button>
        </DialogFooter>
      </div>
    </>
  );
}
