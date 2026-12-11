"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { CliCommandBlock } from "./cli-command-block.client";

type InstallMethod = "shell" | "npm";

const INSTALL_COMMANDS: Record<InstallMethod, string> = {
  shell: "curl -fsSL https://www.sokosumi.com/cli/install.sh | sh",
  npm: "npm i -g @masumi_network/sokosumi",
};

export function CliInstallTabs() {
  const t = useTranslations("App.Developer.Cli.install");
  const [method, setMethod] = useState<InstallMethod>("shell");

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-foreground text-xs font-medium">{t("label")}</p>
        <ToggleGroup
          type="single"
          value={method}
          onValueChange={(value) => {
            if (value === "shell" || value === "npm") {
              setMethod(value);
            }
          }}
          aria-label={t("switcherLabel")}
        >
          <ToggleGroupItem value="shell">{t("methods.shell")}</ToggleGroupItem>
          <ToggleGroupItem value="npm">{t("methods.npm")}</ToggleGroupItem>
        </ToggleGroup>
      </div>

      <CliCommandBlock
        command={INSTALL_COMMANDS[method]}
        label={t(`methods.${method}`)}
      />

      <p className="text-muted-foreground text-xs">{t(`notes.${method}`)}</p>
    </div>
  );
}
