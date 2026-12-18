"use client";

import { REFERENCE_KINDS } from "@sokosumi/soko-bot";
import { useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import {
  REFERENCE_LIBRARY_VIEWS,
  REVIEW_PRIORITIES,
  referenceLibraryParsers,
} from "./search-params";

const ALL = "all";

/**
 * Review or Library, plus the priority and kind both views filter by. Every
 * change re-renders the page on the server, which claims or lists again.
 */
export function ReferenceLibraryViewSwitch() {
  const t = useTranslations("App.Admin.ReferenceLibrary");
  const [params, setParams] = useQueryStates(
    {
      view: referenceLibraryParsers.view,
      priority: referenceLibraryParsers.priority,
      kind: referenceLibraryParsers.kind,
      cursor: referenceLibraryParsers.cursor,
    },
    { shallow: false, history: "push" },
  );

  return (
    <div className="flex flex-wrap items-center gap-3">
      <ToggleGroup
        type="single"
        aria-label={t("views.label")}
        value={params.view}
        onValueChange={(value) => {
          if (!value) return;
          void setParams({
            view: value as (typeof REFERENCE_LIBRARY_VIEWS)[number],
            cursor: null,
          });
        }}
      >
        {REFERENCE_LIBRARY_VIEWS.map((view) => (
          <ToggleGroupItem key={view} value={view}>
            {t(`views.${view}`)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      <ToggleGroup
        type="single"
        aria-label={t("filters.priority")}
        value={params.priority ? String(params.priority) : ALL}
        onValueChange={(value) => {
          if (!value) return;
          void setParams({
            priority:
              REVIEW_PRIORITIES.find(
                (priority) => String(priority) === value,
              ) ?? null,
            cursor: null,
          });
        }}
      >
        <ToggleGroupItem value={ALL}>
          {t("filters.allPriorities")}
        </ToggleGroupItem>
        {REVIEW_PRIORITIES.map((priority) => (
          <ToggleGroupItem
            key={priority}
            value={String(priority)}
            aria-label={t("meta.priority", { priority })}
          >
            {priority}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      <Select
        value={params.kind ?? ALL}
        onValueChange={(value) =>
          void setParams({ kind: value === ALL ? null : value, cursor: null })
        }
      >
        <SelectTrigger
          size="sm"
          aria-label={t("filters.kind")}
          className="w-40"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>{t("filters.allKinds")}</SelectItem>
          {REFERENCE_KINDS.map((kind) => (
            <SelectItem key={kind} value={kind}>
              {kind}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
