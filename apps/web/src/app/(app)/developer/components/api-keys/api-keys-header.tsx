"use client";

import { ExternalLink, Plus } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

import type { ApiKeysHeaderProps } from "./types";

export function ApiKeysHeader({ onCreateClick }: ApiKeysHeaderProps) {
  const t = useTranslations("App.Account.ApiKeys");

  return (
    <CardHeader>
      {/* Same as OAuth clients: phones stack the text above a full-width Create. */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div>
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription className="space-y-1">
            <div>{t("description")}</div>
            <div>
              <Link
                href="https://www.masumi.network/dev/sokosumi/api-reference"
                target="_blank"
                rel="noopener noreferrer"
                className="text-foreground inline-flex min-h-6 items-center gap-1 text-sm underline underline-offset-4"
              >
                {t("apiDocsLink")}
                <ExternalLink className="size-3" />
              </Link>
            </div>
          </CardDescription>
        </div>
        <Button onClick={onCreateClick} className="w-full md:w-auto">
          <Plus className="size-4" />
          {t("createButton")}
        </Button>
      </div>
    </CardHeader>
  );
}
