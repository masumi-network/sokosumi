"use client";
import { Layers, SearchIcon, XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SEO_MAX_PAGES } from "./seo-form-model";
import { SEO_SEARCH_INPUT_CLASS } from "./seo-query-filter";
import { SeoTooltip } from "./seo-shared";

const scopes = ["site", "selected"] as const;
type Scope = (typeof scopes)[number];
export function SeoTrafficPageFilter({
  scope,
  onScope,
  propertyId,
  options,
  selected,
  onApply,
}: {
  scope: Scope;
  propertyId?: string | null;
  onScope: (scope: Scope) => void;
  options: string[];
  selected: string[];
  onApply: (urls: string[]) => void;
}) {
  const t = useTranslations("App.Seo");
  const tSearch = useTranslations("App.PageSearch");
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const matches = options.filter((url) =>
    url.toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Label htmlFor="traffic-pages-scope" className="sr-only">
        {t("siteTraffic.filter")}
      </Label>
      <Select
        value={scope}
        onValueChange={(v) => onScope(v === "selected" ? "selected" : "site")}
      >
        <SeoTooltip content={t("siteTraffic.filter")}>
          <SelectTrigger
            id="traffic-pages-scope"
            size="sm"
            className="bg-card-background border-border h-8 gap-1.5 rounded-lg px-2.5 text-xs font-medium shadow-none"
          >
            <Layers aria-hidden className="text-muted-foreground size-3.5" />
            <SelectValue />
          </SelectTrigger>
        </SeoTooltip>
        <SelectContent>
          {scopes.map((value) => (
            <SelectItem key={value} value={value}>
              <bdi>
                {value === "site" &&
                propertyId &&
                !propertyId.startsWith("sc-domain:")
                  ? t("siteTraffic.propertyPages")
                  : t(`siteTraffic.${value}`)}
              </bdi>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {scope === "selected" && (
        <Popover
          open={open}
          onOpenChange={(value) => {
            if (value) {
              setSearch("");
              setDraft(selected);
            }
            setOpen(value);
          }}
        >
          <PopoverTrigger asChild>
            <Button
              size="sm"
              variant="outline"
              className="bg-card-background border-border h-8 rounded-lg px-2.5 text-xs font-medium shadow-none"
            >
              {t("siteTraffic.choose", { count: selected.length })}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="w-80 max-w-[calc(100vw-2rem)] space-y-3"
          >
            <div className="relative">
              <SearchIcon
                aria-hidden="true"
                className="text-muted-foreground pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2"
              />
              <Input
                type="search"
                aria-label={t("siteTraffic.find")}
                placeholder={t("siteTraffic.find")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className={`${SEO_SEARCH_INPUT_CLASS} ps-9 pe-8 [&::-webkit-search-cancel-button]:hidden`}
              />
              {search ? (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={tSearch("clear")}
                  className="absolute end-0 top-1/2 size-10 -translate-y-1/2 md:end-1 md:size-8"
                  onClick={() => setSearch("")}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              ) : null}
            </div>
            <fieldset className="max-h-56 space-y-1 overflow-y-auto">
              <legend className="sr-only">{t("siteTraffic.selected")}</legend>
              {!matches.length && (
                <p
                  role="status"
                  className="text-muted-foreground px-2 py-2 text-sm"
                >
                  {t("siteTraffic.noMatches")}
                </p>
              )}
              {matches.map((url) => (
                <label
                  key={url}
                  className="hover:bg-muted flex cursor-pointer items-start gap-2 rounded px-2 py-2 text-sm"
                >
                  <Checkbox
                    aria-label={url}
                    checked={draft.includes(url)}
                    disabled={
                      !draft.includes(url) && draft.length >= SEO_MAX_PAGES
                    }
                    onCheckedChange={(checked) =>
                      setDraft((prev) =>
                        checked === true
                          ? [...prev, url]
                          : prev.filter((v) => v !== url),
                      )
                    }
                  />
                  <bdi className="min-w-0 break-all">{url}</bdi>
                </label>
              ))}
            </fieldset>
            <p className="text-muted-foreground text-xs">
              {t("selectPagesLimit", { count: SEO_MAX_PAGES })}
            </p>
            <div className="flex items-center justify-end gap-2">
              {draft.length > 1 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setDraft([])}
                >
                  {t("siteTraffic.clear")}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                disabled={!draft.length || draft.length > SEO_MAX_PAGES}
                onClick={() => {
                  onApply(draft);
                  setOpen(false);
                }}
              >
                {t("siteTraffic.apply")}
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}
