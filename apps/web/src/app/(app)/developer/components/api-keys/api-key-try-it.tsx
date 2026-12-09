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
  | { kind: "unavailable"; status: number }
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
    // `tool` names the copy button: "Copy curl command".
    { key: "readKey", tool: "read", command: API_KEY_READ_COMMAND },
    {
      key: "curl",
      tool: "curl",
      command: apiKeyCurlCommand(getBrowserCoreApiBaseUrl()),
    },
    { key: "cli", tool: "sokosumi", command: "sokosumi auth whoami" },
  ] as const;

  const handleTest = () => {
    startTesting(async () => {
      // A rejected action must not reach the error boundary: it would take
      // the only view of the one-time key with it.
      const result = await testApiKey({ apiKey }).catch(() => null);
      const status = result?.ok === false ? result.error.status : undefined;
      if (result?.ok) {
        setOutcome({ kind: "works", ...result.value });
      } else if (status === 401 || status === 403) {
        setOutcome({ kind: "refused", status });
      } else if (status) {
        setOutcome({ kind: "unavailable", status });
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
            <CliCommandBlock command={step.command} label={step.tool} wrap />
          </li>
        ))}
      </ol>

      <div className="space-y-2">
        <Button
          type="button"
          variant="outline"
          loading={isTesting}
          onClick={handleTest}
        >
          {t("testButton")}
        </Button>
        <p role="status" className="text-sm">
          {outcome?.kind === "works" ? (
            <>
              {t("works", { name: outcome.name })}
              {/* Own line: a long email only breaks when it cannot fit. */}
              <span className="text-muted-foreground block text-xs wrap-anywhere">
                {outcome.email}
              </span>
            </>
          ) : outcome?.kind === "refused" ? (
            t("refused", { status: outcome.status })
          ) : outcome?.kind === "unavailable" ? (
            t("unavailable", { status: outcome.status })
          ) : outcome?.kind === "failed" ? (
            t("failed")
          ) : null}
        </p>
      </div>
    </section>
  );
}
