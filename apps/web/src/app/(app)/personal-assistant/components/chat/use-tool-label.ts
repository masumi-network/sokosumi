"use client";

import { useTranslations } from "next-intl";

/** Human label for a capability the runtime called. */
export function useToolLabel() {
  const t = useTranslations("App.SokoBot.Chat.tools");
  return (toolName: string | null): string => {
    if (!toolName) return t("default");
    return t.has(toolName) ? t(toolName) : toolName.replaceAll("_", " ");
  };
}
