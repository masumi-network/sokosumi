"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

import { CliCommandBlock } from "@/app/developer/components/cli-command-block.client";
import { Button } from "@/components/ui/button";
import { getBrowserCoreApiBaseUrl } from "@/lib/clients/utils/core-api-base-url.browser";

import type { TestApiKey } from "./types";
import { API_KEY_READ_COMMAND, apiKeyCurlCommand } from "./utils";

type TestOutcome =
  | { kind: "works"; name: string; email: string }
  | { kind: "refused"; status: number }
  | { kind: "failed" };

export function ApiKeyTryIt({
  apiKey,
  testApiKey,
}: {
  apiKey: string;
  testApiKey: TestApiKey;
}) {
  const t = useTranslations("App.Account.ApiKeys.CreateDialog.TryIt");
  const [outcome, setOutcome] = useState<TestOutcome | null>(null);
  const [isTesting, startTesting] = useTransition();

  const steps = [
    { key: "readKey", command: API_KEY_READ_COMMAND },
    { key: "curl", command: apiKeyCurlCommand(getBrowserCoreApiBaseUrl()) },
    { key: "cli", command: "sokosumi auth whoami" },
  ] as const;

  const handleTest = () => {
    startTesting(async () => {
      const result = await testApiKey({ apiKey });
      if (result.ok) {
        setOutcome({ kind: "works", ...result.value });
      } else if (result.error.status) {
        setOutcome({ kind: "refused", status: result.error.status });
      } else {
        setOutcome({ kind: "failed" });
      }
    });
  };

  return (
    <section aria-labelledby="api-key-try-it-title" className="space-y-3">
      <div className="space-y-1">
        <h3 id="api-key-try-it-title" className="text-sm font-medium">
          {t("title")}
        </h3>
        <p className="text-muted-foreground text-sm">{t("description")}</p>
      </div>

      <ol className="space-y-2">
        {steps.map((step) => (
          <li key={step.key} className="space-y-1">
            <p className="text-muted-foreground text-xs">
              {t(`steps.${step.key}`)}
            </p>
            <CliCommandBlock
              command={step.command}
              label={t(`steps.${step.key}`)}
            />
          </li>
        ))}
      </ol>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          loading={isTesting}
          onClick={handleTest}
        >
          {t("testButton")}
        </Button>
        <p role="status" className="min-w-0 flex-1 text-sm break-words">
          {outcome?.kind === "works"
            ? t("works", { name: outcome.name, email: outcome.email })
            : outcome?.kind === "refused"
              ? t("refused", { status: outcome.status })
              : outcome?.kind === "failed"
                ? t("failed")
                : null}
        </p>
      </div>
    </section>
  );
}
