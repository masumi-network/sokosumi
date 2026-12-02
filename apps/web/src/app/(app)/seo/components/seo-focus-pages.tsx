"use client";

import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { SEO_FULL_AUDIT_CREDITS, SEO_MAX_FOCUS_PAGES } from "@sokosumi/utils";
import { Check, ChevronsUpDown } from "lucide-react";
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

type SeoFocusPage = ProjectSeoWorkspace["pages"][number];

const pageName = (page: SeoFocusPage) => page.label || page.url;
/** The popover opens inside the dialog that holds the picker: a list portaled to the body cannot scroll by touch there. */
const DIALOG_CONTENT_SELECTOR = '[data-slot="dialog-content"]';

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
  const [container, setContainer] = useState<HTMLElement>();
  const trigger = useRef<HTMLButtonElement>(null);
  const chips = useRef<HTMLUListElement>(null);
  const [showChecked, setShowChecked] = useState(false);
  const groups = seoPagesByHost(workspace);
  const atLimit = focus.length >= SEO_MAX_FOCUS_PAGES;
  const chosen = focus.flatMap((id) => {
    const page = workspace.pages.find((item) => item.id === id);
    return page ? [page] : [];
  });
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
  return (
    <div className="space-y-2">
      <span className="text-sm font-medium" id={`${pickerId}-label`}>
        {t("label")}
      </span>
      <ul ref={chips} className="flex flex-wrap gap-2">
        {chosen.map((page, index) => (
          <li
            key={page.id}
            title={page.url}
            className="bg-background text-foreground inline-flex max-w-full items-center rounded-full pl-3 text-sm"
          >
            <span className="truncate">{chipName(page)}</span>
            {/* The last focus page stays: a full audit starts on one. */}
            <ChipRemoveButton
              data-page={page.id}
              aria-label={t("remove", { page: chipName(page) })}
              disabled={focus.length === 1}
              onClick={() => remove(index)}
            />
          </li>
        ))}
      </ul>
      <span role="status" className="sr-only">
        {chosen.length
          ? t("status", { pages: format.list(chosen.map(chipName)) })
          : null}
      </span>
      <Popover
        open={open}
        onOpenChange={(next) => {
          const dialog = trigger.current?.closest(DIALOG_CONTENT_SELECTOR);
          setContainer(dialog instanceof HTMLElement ? dialog : undefined);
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
            className="text-muted-foreground w-full min-w-0 justify-between gap-2 font-normal"
          >
            <span className="truncate" id={`${pickerId}-choose`}>
              {t("choose")}
            </span>
            <ChevronsUpDown
              aria-hidden
              className="size-4 shrink-0 opacity-50"
            />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          container={container}
          className="w-(--radix-popover-trigger-width) p-0"
        >
          <Command label={t("search")}>
            <CommandInput placeholder={t("search")} />
            <CommandList>
              <CommandEmpty>{t("empty")}</CommandEmpty>
              {groups.map(({ host, pages }) => (
                <CommandGroup key={host} heading={host}>
                  {pages.map((page) => {
                    const selected = focus.includes(page.id);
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
                      >
                        <Check
                          aria-hidden
                          className={cn("size-4", !selected && "opacity-0")}
                        />
                        <span className="truncate">
                          {nameAmong(page, pages)}
                        </span>
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              ))}
            </CommandList>
            <p className="text-muted-foreground border-t px-3 py-2 text-xs">
              {t("limit", { count: SEO_MAX_FOCUS_PAGES })}
            </p>
          </Command>
        </PopoverContent>
      </Popover>
      <p className="text-muted-foreground text-sm" id={helpId}>
        {t("help", { credits: SEO_FULL_AUDIT_CREDITS })}
      </p>
      {plan.pageCheckPages.length ? (
        <div className="text-muted-foreground text-sm">
          <span>{t("checked", { count: plan.pageCheckPages.length })}</span>
          {" · "}
          <button
            type="button"
            className="text-foreground underline-offset-4 hover:underline focus-visible:underline"
            aria-expanded={showChecked}
            aria-controls={checkedId}
            onClick={() => setShowChecked((shown) => !shown)}
          >
            {t(showChecked ? "hide" : "show")}
          </button>
          <ul id={checkedId} hidden={!showChecked} className="mt-1 space-y-1">
            {plan.pageCheckPages.map((page) => (
              <li key={page.id} className="truncate" title={page.url}>
                {page.url}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
