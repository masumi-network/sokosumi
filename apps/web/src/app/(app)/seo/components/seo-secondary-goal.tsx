"use client";

import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { type BriefPage, SEO_SECONDARY_ACTIONS } from "./seo-brief-model";

export function SeoSecondaryGoal({
  page: { action, secondaryAction },
  onChange,
}: {
  page: Pick<BriefPage, "action" | "secondaryAction">;
  onChange: (value: BriefPage["secondaryAction"]) => void;
}) {
  const t = useTranslations("App.Seo.brief");
  if (!action || action === "none") return null;
  const label = secondaryAction
    ? t("secondary", {
        goal: t(`actions.${secondaryAction.replaceAll(" ", "_")}`),
      })
    : t("addSecondary");
  return (
    <Select
      value={secondaryAction ?? ""}
      onValueChange={(value) =>
        onChange(SEO_SECONDARY_ACTIONS.find((option) => option === value))
      }
    >
      <SelectTrigger
        size="sm"
        aria-label={label}
        className="max-w-full cursor-pointer justify-start gap-1.5 px-2 py-1 text-start text-sm whitespace-normal data-[size=sm]:h-auto pointer-coarse:min-h-12"
      >
        {!secondaryAction && <Plus aria-hidden className="size-3.5" />}
        <span className="min-w-0 wrap-anywhere">{label}</span>
      </SelectTrigger>
      <SelectContent
        align="start"
        position="popper"
        className="max-w-[min(18rem,calc(100vw-2rem))]"
      >
        <p className="max-w-60 px-2 py-1.5 text-muted-foreground text-xs whitespace-normal">
          {t("secondaryHint")}
        </p>
        {secondaryAction && (
          <SelectItem value="remove">{t("removeSecondary")}</SelectItem>
        )}
        {SEO_SECONDARY_ACTIONS.filter((value) => value !== action).map(
          (value) => (
            <SelectItem key={value} value={value}>
              {t(`actions.${value.replaceAll(" ", "_")}`)}
            </SelectItem>
          ),
        )}
      </SelectContent>
    </Select>
  );
}
