"use client";

import { useFormatter, useTranslations } from "next-intl";
import type { CoworkerOffer, CoworkerOption } from "@/lib/types/coworker";
import { stripInlineMarkdown } from "@/lib/utils/strip-markdown";
import {
  BriefAvatarTile,
  type BriefExampleItem,
  BriefShell,
} from "./brief-shell";
import { AssigneeAvatar } from "./task-assignee-picker";

/**
 * The task-only coworker a new Task is assigned to: who it is, what it is
 * good at, templates to start from, and what it has sent back before.
 */
export function CoworkerBrief({
  coworker,
  onUseOffer,
}: {
  coworker: CoworkerOption;
  onUseOffer: (offer: CoworkerOffer) => void;
}) {
  const t = useTranslations("App.Tasks.AgentBrief");
  const format = useFormatter();
  const offers = coworker.offers ?? [];
  const strengths = coworker.profile?.capabilities ?? [];
  const facts = [
    coworker.caption,
    coworker.vendor.name
      ? t("byAuthor", { author: coworker.vendor.name })
      : null,
  ].filter((fact): fact is string => Boolean(fact));
  const examples: BriefExampleItem[] = offers.flatMap((offer) =>
    (offer.outputs ?? []).flatMap((output, index) =>
      output.url
        ? [
            {
              key: `${offer.title}-${index}`,
              href: output.url,
              name: output.label ?? offer.title,
              imageSrc: output.type === "image" ? output.url : null,
            },
          ]
        : [],
    ),
  );

  return (
    <BriefShell
      label={t("label", { agent: coworker.name })}
      avatar={
        <BriefAvatarTile>
          <AssigneeAvatar option={coworker} />
        </BriefAvatarTile>
      }
      name={coworker.name}
      facts={facts}
      profileHref={`/agents/coworkers/${coworker.slug}`}
      lead={stripInlineMarkdown(coworker.description ?? "")}
      examples={examples}
    >
      {strengths.length > 0 || offers.length > 0 ? (
        <p className="text-muted-foreground text-sm text-pretty">
          {strengths.length > 0
            ? t.rich("goodAt", {
                items: () => (
                  <span className="text-foreground">
                    {format.list(strengths)}
                  </span>
                ),
              })
            : null}
          {strengths.length > 0 && offers.length > 0 ? " " : null}
          {offers.length > 0
            ? t.rich("startFrom", {
                items: () =>
                  format.list(
                    offers.map((offer) => (
                      <button
                        key={offer.title}
                        type="button"
                        onClick={() => onUseOffer(offer)}
                        aria-label={t("useTemplate", { title: offer.title })}
                        className="decoration-muted-foreground hover:decoration-foreground text-foreground cursor-pointer underline decoration-dashed underline-offset-4"
                      >
                        {offer.title}
                      </button>
                    )),
                    { type: "disjunction" },
                  ),
              })
            : null}
        </p>
      ) : null}
    </BriefShell>
  );
}
