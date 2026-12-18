"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { SEO_FULL_AUDIT_CREDITS, SEO_MAX_FOCUS_PAGES } from "@sokosumi/utils";
import { Check, ChevronDown, ChevronsUpDown } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { ChipRemoveButton } from "@/components/ui/chip-remove-button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  type seoFocusPlan,
  seoFocusSite,
  seoPagesByHost,
} from "./seo-focus-pages-model";
import { SEO_DIALOG_CONTENT_SELECTOR } from "./seo-scroll-dialog";

type SeoFocusPage = ProjectSeoWorkspace["pages"][number];

const pageName = (page: SeoFocusPage) => page.label || page.url;

/** The focus pages of a one-off full audit: chips, a menu of the selected pages by host, and the pages the free check reads. */
export function SeoFocusPages({
  workspace,
  focus,
  plan,
  onToggle,
}: {
  workspace: Pick<ProjectSeoWorkspace, "pages" | "scope">;
  focus: readonly string[];
  plan: ReturnType<typeof seoFocusPlan>;
  onToggle: (pageId: string, checked: boolean) => void;
}) {
  const t = useTranslations("App.Seo.analysis.focus");
  const tAnalysis = useTranslations("App.Seo.analysis");
  const format = useFormatter();
  const pickerId = useId();
  const helpId = useId();
  const checkedId = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [container, setContainer] = useState<HTMLElement>();
  const trigger = useRef<HTMLButtonElement>(null);
  const chips = useRef<HTMLUListElement>(null);
  const [showChecked, setShowChecked] = useState(false);
  const groups = seoPagesByHost(workspace);
  const orderedPages = groups.flatMap((group) => group.pages);
  const maxShortcut = Math.min(orderedPages.length, SEO_MAX_FOCUS_PAGES);
  const shortcutOf = new Map(
    orderedPages
      .slice(0, maxShortcut)
      .map((page, index) => [page.id, index + 1]),
  );
  const atLimit = focus.length >= SEO_MAX_FOCUS_PAGES;
  const chosen = focus.flatMap((id) => {
    const page = workspace.pages.find((item) => item.id === id);
    return page ? [page] : [];
  });
  function handleCommandKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (
      orderedPages.length <= 1 ||
      search ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    ) {
      return;
    }
    if (event.key.length !== 1) return;
    const digit = Number(event.key);
    if (!Number.isInteger(digit) || digit < 1 || digit > maxShortcut) {
      return;
    }
    const page = orderedPages[digit - 1];
    if (!page) return;
    event.preventDefault();
    const selected = focus.includes(page.id);
    const disabled = (atLimit && !selected) || (selected && focus.length === 1);
    if (!disabled) onToggle(page.id, !selected);
  }
  // Two pages with one name say which site each is on, and their path where the site is the same.
  const nameAmong = (page: SeoFocusPage, pages: readonly SeoFocusPage[]) => {
    const named = pages.filter((item) => pageName(item) === pageName(page));
    return named.length > 1
      ? `${pageName(page)} · ${seoFocusSite(
          page.url,
          named.map((item) => item.url),
        )}`
      : pageName(page);
  };
  const chipName = (page: SeoFocusPage) => nameAmong(page, chosen);
  function remove(index: number) {
    const next = chosen[index + 1] ?? chosen[index - 1];
    flushSync(() => onToggle(chosen[index].id, false));
    // The removed chip took the focus with it: the next chip keeps the place, else the menu.
    const button = chips.current?.querySelector<HTMLButtonElement>(
      `[data-page="${CSS.escape(next?.id ?? "")}"]`,
    );
    (button && !button.disabled ? button : trigger.current)?.focus();
  }
  const singleChosen = chosen.length === 1 ? chosen[0] : null;
  return (
    <div className="bg-muted space-y-2.5 rounded-lg p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs">
          <span className="font-medium" id={`${pickerId}-label`}>
            {t("label")}
          </span>
          <span className="text-muted-foreground" aria-hidden="true">
            ·
          </span>
          <span className="text-muted-foreground tabular-nums">
            {t("count", { count: chosen.length, max: SEO_MAX_FOCUS_PAGES })}
          </span>
        </div>
        <span
          className="text-muted-foreground text-xs tabular-nums"
          id={helpId}
        >
          {t("creditEach", { credits: SEO_FULL_AUDIT_CREDITS })}
        </span>
      </div>
      <span role="status" className="sr-only">
        {chosen.length
          ? t("status", { pages: format.list(chosen.map(chipName)) })
          : null}
      </span>
      <Popover
        open={open}
        onOpenChange={(next) => {
          const dialog = trigger.current?.closest(SEO_DIALOG_CONTENT_SELECTOR);
          setContainer(dialog instanceof HTMLElement ? dialog : undefined);
          if (!next) setSearch("");
          setOpen(next);
        }}
      >
        {/* The trigger opens the list; the search field in it is the combobox. */}
        <PopoverTrigger asChild>
          <Button
            ref={trigger}
            type="button"
            variant="outline"
            // The name says the field and the visible text.
            aria-labelledby={`${pickerId}-label ${pickerId}-choose`}
            aria-describedby={helpId}
            className={cn(
              "w-full min-w-0 justify-between gap-2 font-normal",
              chosen.length ? "text-foreground" : "text-muted-foreground",
              open && "border-foreground",
            )}
          >
            <span
              className={cn("truncate", chosen.length > 0 && "font-medium")}
              id={`${pickerId}-choose`}
              title={singleChosen?.url}
            >
              {singleChosen
                ? chipName(singleChosen)
                : chosen.length > 1
                  ? t("selectedCount", { count: chosen.length })
                  : t("choose")}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1.5">
              {chosen.length > 1 ? (
                <span className="text-muted-foreground text-xs">
                  {t("change")}
                </span>
              ) : null}
              <ChevronsUpDown
                aria-hidden="true"
                className="text-muted-foreground size-4 shrink-0"
              />
            </span>
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          container={container}
          className="w-(--radix-popover-trigger-width) p-0"
        >
          <Command label={t("search")} onKeyDown={handleCommandKeyDown}>
            <CommandInput
              placeholder={t("search")}
              value={search}
              onValueChange={setSearch}
            />
            <CommandList>
              <CommandEmpty>{t("empty")}</CommandEmpty>
              {groups.map(({ host, pages }) => (
                <CommandGroup key={host} heading={host}>
                  {pages.map((page) => {
                    const selected = focus.includes(page.id);
                    const shortcut = shortcutOf.get(page.id);
                    const deltaLabel = selected
                      ? focus.length > 1
                        ? t("removeCreditsTag", {
                            credits: SEO_FULL_AUDIT_CREDITS,
                          })
                        : t("fullAuditTag")
                      : atLimit
                        ? t("limitTag", { max: SEO_MAX_FOCUS_PAGES })
                        : t("addCreditsTag", {
                            credits: SEO_FULL_AUDIT_CREDITS,
                          });
                    return (
                      <CommandItem
                        key={page.id}
                        value={`${pageName(page)} ${page.url}`}
                        disabled={
                          (atLimit && !selected) ||
                          (selected && focus.length === 1)
                        }
                        aria-checked={selected}
                        onSelect={() => onToggle(page.id, !selected)}
                        className="justify-between gap-2"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <span
                            aria-hidden="true"
                            className={cn(
                              "inline-flex size-4 shrink-0 items-center justify-center rounded-sm border",
                              selected
                                ? "border-foreground bg-foreground text-background"
                                : "border-input bg-background",
                            )}
                          >
                            {selected ? (
                              <Check className="text-background size-3" />
                            ) : null}
                          </span>
                          <span
                            className={cn(
                              "truncate",
                              selected && "font-medium",
                            )}
                          >
                            {nameAmong(page, pages)}
                          </span>
                        </span>
                        <span
                          aria-hidden="true"
                          className="text-muted-foreground inline-flex shrink-0 items-center gap-1.5 text-xs tabular-nums"
                        >
                          <span>{deltaLabel}</span>
                          {!search &&
                          orderedPages.length > 1 &&
                          shortcut !== undefined ? (
                            <kbd className="border-control-border bg-background text-muted-foreground hidden rounded border px-1 font-mono text-xs md:inline-flex">
                              {shortcut}
                            </kbd>
                          ) : null}
                        </span>
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              ))}
            </CommandList>
            <div className="bg-senary text-muted-foreground flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 text-xs">
              <span>
                {t("uncheckedFree")}
                {orderedPages.length > 1 ? (
                  <span className="hidden md:inline">
                    {"\u00a0·\u00a0"}
                    {t("shortcutHint", { max: maxShortcut })}
                  </span>
                ) : null}
              </span>
              <span className="tabular-nums">
                {plan.credits > 0
                  ? `${tAnalysis("approxCredits", { credits: plan.credits })}\u00a0·\u00a0${t(
                      "selectedCounter",
                      {
                        count: chosen.length,
                        max: SEO_MAX_FOCUS_PAGES,
                      },
                    )}`
                  : t("selectedCounter", {
                      count: chosen.length,
                      max: SEO_MAX_FOCUS_PAGES,
                    })}
              </span>
            </div>
          </Command>
        </PopoverContent>
      </Popover>
      {chosen.length > 1 ? (
        <ul ref={chips} className="flex flex-wrap gap-1.5">
          {chosen.map((page, index) => (
            <li
              key={page.id}
              title={page.url}
              className="border-border bg-background text-foreground inline-flex max-w-full items-center rounded-md border pl-2.5 text-xs font-medium"
            >
              <span className="truncate">{chipName(page)}</span>
              <ChipRemoveButton
                data-page={page.id}
                aria-label={t("remove", { page: chipName(page) })}
                onClick={() => remove(index)}
              />
            </li>
          ))}
        </ul>
      ) : null}
      {plan.pageCheckPages.length ? (
        <div className="border-border border-t pt-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">
              <span className="text-foreground font-medium">
                {t("additionalLabel")}
              </span>
              {"\u00a0·\u00a0"}
              {t("additionalCount", { count: plan.pageCheckPages.length })}
            </span>
            <button
              type="button"
              className="focus-visible:ring-ring text-foreground -my-2 inline-flex min-h-10 items-center gap-1 rounded-sm px-1 font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:underline md:my-0 md:min-h-8 md:px-0"
              aria-expanded={showChecked}
              aria-controls={checkedId}
              onClick={() => setShowChecked((shown) => !shown)}
            >
              {t(showChecked ? "hide" : "show")}
              <ChevronDown
                aria-hidden="true"
                className={cn(
                  "size-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none",
                  showChecked && "rotate-180",
                )}
              />
            </button>
          </div>
          <ul
            id={checkedId}
            hidden={!showChecked}
            className="text-muted-foreground mt-2 space-y-1"
          >
            {plan.pageCheckPages.map((page) => (
              <li
                key={page.id}
                className="[overflow-wrap:anywhere]"
                title={page.url}
              >
                {page.url}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
