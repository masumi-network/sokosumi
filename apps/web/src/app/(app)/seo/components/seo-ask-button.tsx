"use client";

import { useTranslations } from "next-intl";
import { useSeoAskButtonToastOffset } from "@/hooks/effects/use-seo-ask-button-toast-offset";
import { SeoAgentOrb } from "./seo-chat-turn";
import type { SeoWorkspaceModel } from "./use-seo-workspace";
import "./seo-ask-button.css";

/** The chat sheet gives the focus back to this button when it closes. */
export const SEO_ASK_BUTTON_ID = "seo-ask-agent";

/**
 * Space under the last row of the page, so the page end clears the button: its bottom offset, its height and a
 * 0.75rem gap. On a phone the offset grows with the home indicator; from sm up the button is 2.75rem at 1.5rem.
 */
export const SEO_ASK_BUTTON_CLEARANCE_CLASS =
  "pb-[calc(max(0.75rem,env(safe-area-inset-bottom))+3.25rem)] sm:pb-20" as const;

/**
 * The one way to the SEO agent, in one place on every tab: a button that
 * floats over the page and opens the chat sheet. The sheet and every dialog
 * cover it, so it is never a second control next to an open one.
 */
export function SeoAskButton({ model }: { model: SeoWorkspaceModel }) {
  const t = useTranslations("App.Seo");
  useSeoAskButtonToastOffset();
  return (
    <button
      type="button"
      id={SEO_ASK_BUTTON_ID}
      aria-label={t("agent.ask")}
      // The icon alone at every width, with the name as the label and as the hint of a pointer: a pill with
      // words stood over the end of a row, where its impact label or its number is, on a page at rest.
      title={t("agent.ask")}
      onClick={() => model.openChat()}
      // On a phone with a home indicator the button stays over it. There it has the 40 px of the other phone
      // controls and stands near the edge: it covers less of the row end under it while the page scrolls.
      // A chat bubble with the agent's face in it, as in the chat it opens: three round corners and one tight
      // corner at the page edge, the tail of a bubble. The face carries the colour, so the bubble stays quiet.
      className="bg-card border-border hover:bg-accent press focus-visible:ring-ring focus-visible:ring-offset-background fixed end-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-40 inline-flex size-10 items-center justify-center rounded-2xl rounded-ee-sm border shadow-lg transition-colors outline-none focus-visible:ring-2 focus-visible:ring-offset-2 sm:end-6 sm:bottom-6 sm:size-11"
    >
      <SeoAgentOrb interactive={false} className="size-7" />
    </button>
  );
}
