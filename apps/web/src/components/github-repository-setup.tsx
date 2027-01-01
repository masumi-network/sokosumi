"use client";

import type {
  ConnectSokoBotIntegrationRequest,
  SokoBotIntegrations,
} from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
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
  return (
    <>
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
            {option === "read_only"
              ? t("githubReadOnly")
              : option === "read_write"
                ? t("githubReadWrite")
                : t("githubManaged")}
          </label>
        ))}
      </RadioGroup>
      {access === "managed_read_only" && (
        <p className="text-sm text-muted-foreground">
          {t("githubManagedWarning")}
        </p>
      )}
      {installUrl && (
        <div className="space-y-2 text-sm">
          <a
            href={installUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium underline underline-offset-4"
          >
            {t("githubRepositories")}
          </a>
          <p className="text-muted-foreground">{t("githubInstall")}</p>
        </div>
      )}
    </>
  );
}
