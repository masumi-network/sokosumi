import {
  ArrowRight,
  ExternalLink,
  KeyRound,
  Plug,
  Terminal,
} from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

import { CliCommandBlock } from "./cli-command-block.client";
import { CliInstallTabs } from "./cli-install-tabs.client";

const AUTH_STEPS = [
  {
    key: "login" as const,
    command: "sokosumi auth login",
  },
  {
    key: "whoami" as const,
    command: "sokosumi auth whoami",
  },
  {
    key: "apiKey" as const,
    command: 'export SOKOSUMI_API_KEY="soko_mainnet_..."',
  },
] as const;

const SKILLS_STEPS = [
  {
    key: "install" as const,
    command: "sokosumi skills install",
  },
  {
    key: "npx" as const,
    command:
      "npx skills add https://github.com/masumi-network/sokosumi --full-depth --skill sokosumi",
  },
  {
    key: "update" as const,
    command: "sokosumi update",
  },
] as const;

const COMMAND_EXAMPLES = [
  {
    key: "tui" as const,
    command: "sokosumi",
  },
  {
    key: "agentsList" as const,
    command: "sokosumi agents list --json",
  },
  {
    key: "agentsHire" as const,
    command: `sokosumi agents hire <AGENT_ID> --input-json '{"query":"..."}' --json`,
  },
  {
    key: "tasksCreate" as const,
    command:
      'sokosumi tasks create --name "Weekly audit" --coworker-id <ID> --json',
  },
  {
    key: "tasksList" as const,
    command: "sokosumi tasks list --json",
  },
  {
    key: "jobsList" as const,
    command: "sokosumi jobs list --json",
  },
  {
    key: "workspacesList" as const,
    command: "sokosumi workspaces list --json",
  },
  {
    key: "helpAll" as const,
    command: "sokosumi help --all",
  },
] as const;

export async function CliSection() {
  const t = await getTranslations("App.Developer.Cli");

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="border-border bg-muted flex size-10 shrink-0 items-center justify-center rounded-lg border">
                <Terminal
                  aria-hidden="true"
                  className="text-foreground size-5"
                />
              </div>
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle>{t("title")}</CardTitle>
                  <Badge variant="muted">@masumi_network/sokosumi</Badge>
                  <Badge variant="outline">{t("runtimeBadge")}</Badge>
                </div>
                <CardDescription>{t("description")}</CardDescription>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button asChild size="sm" variant="outline">
                <Link href="/developer/api-keys">
                  <KeyRound aria-hidden="true" className="size-4" />
                  {t("links.apiKeys")}
                </Link>
              </Button>
              <Button asChild size="sm" variant="outline">
                <Link href="/connections">
                  <Plug aria-hidden="true" className="size-4" />
                  {t("links.mcp")}
                </Link>
              </Button>
              <Button asChild size="sm" variant="ghost">
                <Link
                  href="https://www.npmjs.com/package/@masumi_network/sokosumi"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t("links.npm")}
                  <ExternalLink aria-hidden="true" className="size-3.5" />
                </Link>
              </Button>
              <Button asChild size="sm" variant="ghost">
                <Link
                  href="https://github.com/masumi-network/sokosumi/tree/main/apps/cli"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t("links.github")}
                  <ExternalLink aria-hidden="true" className="size-3.5" />
                </Link>
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          <CliInstallTabs />
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("auth.title")}</CardTitle>
            <CardDescription>{t("auth.description")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {AUTH_STEPS.map(({ key, command }) => (
              <div key={key} className="space-y-1.5">
                <p className="text-foreground text-xs font-medium">
                  {t(`auth.steps.${key}.title`)}
                </p>
                <p className="text-muted-foreground text-xs">
                  {t(`auth.steps.${key}.description`)}
                </p>
                <CliCommandBlock
                  command={command}
                  label={t(`auth.steps.${key}.title`)}
                />
              </div>
            ))}
            <div className="border-border border-t pt-3">
              <Button asChild variant="link" size="sm" className="h-auto px-0">
                <Link href="/developer/api-keys">
                  {t("auth.manageKeysLink")}
                  <ArrowRight aria-hidden="true" className="size-3.5" />
                </Link>
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("skills.title")}</CardTitle>
            <CardDescription>{t("skills.description")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {SKILLS_STEPS.map(({ key, command }) => (
              <div key={key} className="space-y-1.5">
                <p className="text-foreground text-xs font-medium">
                  {t(`skills.steps.${key}.title`)}
                </p>
                <p className="text-muted-foreground text-xs">
                  {t(`skills.steps.${key}.description`)}
                </p>
                <CliCommandBlock
                  command={command}
                  label={t(`skills.steps.${key}.title`)}
                />
              </div>
            ))}
            <p className="text-muted-foreground border-border border-t pt-3 text-xs">
              {t("skills.supportedAgentsNote")}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("commands.title")}</CardTitle>
          <CardDescription>{t("commands.description")}</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {COMMAND_EXAMPLES.map(({ key, command }) => (
              <li
                key={key}
                className="border-border bg-background flex flex-col justify-between gap-2.5 rounded-lg border p-3.5"
              >
                <div className="space-y-0.5">
                  <p className="text-foreground text-sm font-medium">
                    {t(`commands.items.${key}.title`)}
                  </p>
                  <p className="text-muted-foreground text-xs">
                    {t(`commands.items.${key}.description`)}
                  </p>
                </div>
                <CliCommandBlock
                  command={command}
                  label={t(`commands.items.${key}.title`)}
                />
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
