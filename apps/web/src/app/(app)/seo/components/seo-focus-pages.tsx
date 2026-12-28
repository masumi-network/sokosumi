"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { SEO_FULL_AUDIT_CREDITS, SEO_MAX_FOCUS_PAGES } from "@sokosumi/utils";
import { Check, ChevronDown, ChevronsUpDown, FileText } from "lucide-react";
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
    if (search || event.metaKey || event.ctrlKey || event.altKey) {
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
    <div className="space-y-2">
      <span role="status" className="sr-only">
        {chosen.length
          ? t("status", { pages: format.list(chosen.map(chipName)) })
          : null}
      </span>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span
          className="inline-flex items-center gap-2 text-sm font-medium"
          id={`${pickerId}-label`}
        >
          <FileText
            aria-hidden
            className="text-muted-foreground size-4 shrink-0"
          />
          {t("label", { count: Math.max(chosen.length, 1) })}
        </span>
        {/* One page has no other to choose: its name is the whole answer. */}
        {singleChosen && orderedPages.length === 1 ? (
          <span className="min-w-0 truncate text-sm" title={singleChosen.url}>
            {chipName(singleChosen)}
          </span>
        ) : (
          <Popover
            open={open}
            onOpenChange={(next) => {
              const dialog = trigger.current?.closest(
                SEO_DIALOG_CONTENT_SELECTOR,
              );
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
                className={cn(
                  "min-w-0 flex-1 basis-48 justify-between gap-2 font-normal",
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
                <ChevronsUpDown
                  aria-hidden="true"
                  className="text-muted-foreground size-4 shrink-0"
                />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              container={container}
              collisionBoundary={container}
              collisionPadding={8}
              className="w-(--radix-popover-trigger-width) max-w-(--radix-popover-content-available-width) p-0"
            >
              <Command
                className="h-auto max-h-[calc(var(--radix-popover-content-available-height)-2px)] [&_[cmdk-input-wrapper]]:shrink-0"
                label={t("search")}
                onKeyDown={handleCommandKeyDown}
              >
                <CommandInput
                  aria-describedby={helpId}
                  placeholder={t("search")}
                  value={search}
                  onValueChange={setSearch}
                />
                <CommandList label={t("choose")}>
                  <CommandEmpty>{t("empty")}</CommandEmpty>
                  {groups.map(({ host, pages }) => (
                    <CommandGroup key={host} heading={host}>
                      {pages.map((page) => {
                        const selected = focus.includes(page.id);
                        const shortcut = shortcutOf.get(page.id);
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
                            {!search && shortcut !== undefined ? (
                              <kbd
                                aria-hidden="true"
                                className="border-control-border bg-background text-muted-foreground hidden shrink-0 rounded border px-1 font-mono text-xs md:inline-flex"
                              >
                                {shortcut}
                              </kbd>
                            ) : null}
                          </CommandItem>
                        );
                      })}
                    </CommandGroup>
                  ))}
                </CommandList>
                {/* The price and the limit once, not on every row. */}
                <p
                  id={helpId}
                  className="text-muted-foreground border-t px-3 py-2 text-xs"
                >
                  {t("hint", {
                    credits: SEO_FULL_AUDIT_CREDITS,
                    max: SEO_MAX_FOCUS_PAGES,
                  })}
                  {groups.length > 1 ? ` ${t("uncheckedFree")}` : null}
                </p>
              </Command>
            </PopoverContent>
          </Popover>
        )}
      </div>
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
        <div className="text-muted-foreground text-xs">
          <button
            type="button"
            className="focus-visible:ring-ring hover:text-foreground inline-flex min-h-10 items-center gap-1 rounded-sm text-start outline-none focus-visible:ring-2 md:min-h-8"
            aria-expanded={showChecked}
            aria-controls={checkedId}
            onClick={() => setShowChecked((shown) => !shown)}
          >
            {t("additionalLabel")}
            {"\u00a0·\u00a0"}
            {t("additionalCount", { count: plan.pageCheckPages.length })}
            <ChevronDown
              aria-hidden="true"
              className={cn(
                "size-3.5 shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none",
                showChecked && "rotate-180",
              )}
            />
          </button>
          <ul id={checkedId} hidden={!showChecked} className="mt-1 space-y-1">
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
