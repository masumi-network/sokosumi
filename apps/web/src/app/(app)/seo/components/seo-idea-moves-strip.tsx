"use client";

import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";

/** Says how many keyword ideas are already moves in Actions, with the way there. */
export function SeoIdeaMovesStrip({
  count,
  onOpen,
}: {
  count: number;
  onOpen: () => void;
}) {
  const t = useTranslations("App.Seo.keywords.ideas");
  return (
    <div
      data-testid="seo-ideas-moves-strip"
      className={cn(
        HOLDER_ITEM_CLASS,
        "flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm",
      )}
    >
      <span className="text-muted-foreground text-xs font-medium">
        {t("movesStrip", { count })}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-auto px-2 py-1 text-xs"
        onClick={onOpen}
      >
        {t("viewInActions")}
        <ArrowRight aria-hidden className="size-3.5" />
      </Button>
    </div>
  );
}
