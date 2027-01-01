"use client";

import type {
  ConnectSokoBotIntegrationRequest,
  SokoBotIntegrations,
} from "@sokosumi/core-client";
import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

type Access = NonNullable<ConnectSokoBotIntegrationRequest["githubAccess"]>;
export function GithubRepositorySetup({
  apps,
  managed,
  access,
  onChange,
  busy,
}: {
  apps: SokoBotIntegrations["githubApps"];
  managed?: boolean;
  access: Access;
  onChange: (access: Access) => void;
  busy: boolean;
}) {
  const t = useTranslations("App.SokoBot.Integrations");
  const installUrl = apps?.find((app) => app.access === access)?.installUrl;
  const options: Access[] = apps?.map((app) => app.access) ?? [];
  if (managed) options.push("managed_read_only");
  const label = (option: Access) =>
    option === "read_only"
      ? t("githubReadOnly")
      : option === "read_write"
        ? t("githubReadWrite")
        : t("githubManaged");
  return (
    <div className="space-y-3">
      {options.length > 1 ? (
        <RadioGroup
          value={access}
          onValueChange={(value) => {
            const choice = options.find((option) => option === value);
            if (choice) onChange(choice);
          }}
          disabled={busy}
          aria-label={t("githubTitle")}
          className="gap-0"
        >
          {options.map((option) => (
            <label
              key={option}
              className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium"
            >
              <RadioGroupItem value={option} />
              {label(option)}
            </label>
          ))}
        </RadioGroup>
      ) : (
        // One way to connect is a fact, not a choice.
        options.map((option) => (
          <p key={option} className="text-sm font-medium">
            {label(option)}
          </p>
        ))
      )}
      {access === "managed_read_only" && (
        <Alert role="status">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription className="text-foreground">
            {t("githubManagedWarning")}
          </AlertDescription>
        </Alert>
      )}
      {installUrl && (
        <div className="space-y-1 text-sm">
          <a
            href={installUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-6 items-center font-medium underline underline-offset-4"
          >
            {t("githubRepositories")}
          </a>
          <p className="text-muted-foreground">{t("githubInstall")}</p>
        </div>
      )}
    </div>
  );
}
