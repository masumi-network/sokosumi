"use client";

import { useTranslations } from "next-intl";
import { SeoAgentMark } from "./seo-agent-mark";
import type { SeoWorkspaceModel } from "./use-seo-workspace";
import "./seo-ask-button.css";

/** The chat sheet gives the focus back to this button when it closes. */
export const SEO_ASK_BUTTON_ID = "seo-ask-agent";

/** Beside the sticky tab scroller so it cannot cover page actions. */
export function SeoAskButton({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  return (
    <button
      type="button"
      id={SEO_ASK_BUTTON_ID}
      aria-label={t("agent.ask")}
      title={t("agent.ask")}
      onClick={() => model.openChat()}
      className="bg-card border-border hover:bg-accent press focus-visible:ring-ring focus-visible:ring-offset-background inline-flex size-10 shrink-0 items-center justify-center rounded-2xl rounded-ee-sm border shadow-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
    >
      <SeoAgentMark className="size-7" />
    </button>
  );
}
