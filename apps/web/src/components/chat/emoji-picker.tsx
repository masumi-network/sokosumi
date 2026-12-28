"use client";

import { SmilePlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import { useScrollIntoViewWhen } from "@/hooks/effects/use-scroll-into-view-when";
import { useEmojiPickerMaxHeight } from "@/hooks/use-emoji-picker-max-height";
import { useFrequentlyUsedEmojis } from "@/hooks/use-frequently-used-emojis";
import { cn } from "@/lib/utils";
import {
  type EmojiCatalogEntry,
  type EmojiCategoryId,
  FREQUENTLY_USED_SECTION_ID,
  listEmojiCatalogSections,
  listEmojiCategories,
  searchEmojiCatalog,
} from "@/lib/utils/emoji-shortcodes";

const FREQUENTLY_USED_NAV_EMOJI = "🕒";
const SEARCH_NAV_ID = "search" as const;

type NavTargetId =
  | typeof SEARCH_NAV_ID
  | typeof FREQUENTLY_USED_SECTION_ID
  | EmojiCategoryId;

export interface EmojiPickerProps {
  /** The consumer records the use (`recordEmojiUse`) once it acts on the pick. */
  onPick: (emoji: string) => void;
  title: string;
  ariaLabel: string;
  align?: "start" | "end" | "center";
  triggerClassName?: string;
  /** Portal host for Sheet/Dialog embedding so touch scroll stays allowlisted. */
  portalContainer?: HTMLElement | null;
}

function EmojiGridButton({
  entry,
  onPick,
}: {
  entry: EmojiCatalogEntry;
  onPick: (emoji: string) => void;
}) {
  const primaryName = entry.names[0] ?? entry.description;
  return (
    <button
      type="button"
      title={`:${primaryName}:`}
      aria-label={entry.description || primaryName}
      className="press hover:bg-muted focus-visible:ring-ring flex size-8 items-center justify-center rounded-md text-lg outline-none transition-[color,background-color,border-color,transform] focus-visible:ring-2"
      onClick={() => onPick(entry.emoji)}
    >
      {entry.emoji}
    </button>
  );
}

function NavButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={cn(
        "hover:bg-muted focus-visible:ring-ring flex size-8 shrink-0 items-center justify-center rounded-md text-base outline-none focus-visible:ring-2",
        active && "bg-muted ring-ring ring-1",
      )}
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/**
 * The trigger and the popover shell. Everything with a cost lives in
 * `EmojiPickerPanel`, which Radix mounts only while the popover is open: the
 * catalog sections, the search state, and the viewport subscription whose
 * snapshot reads the root font size through `getComputedStyle`. A chat
 * transcript renders one picker per row, so a closed picker has to be no more
 * than a button.
 */
export function EmojiPicker({
  onPick,
  title,
  ariaLabel,
  align = "start",
  triggerClassName,
  portalContainer,
}: EmojiPickerProps) {
  const [open, setOpen] = useState(false);
  // Radix keeps the content mounted through its exit animation. A reopen
  // inside that window would otherwise reuse the old panel, with its query
  // and no refocus, so each opening gets a fresh one.
  const [opening, setOpening] = useState(0);

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      setOpening((count) => count + 1);
    }
    setOpen(nextOpen);
  }

  function handlePick(emoji: string) {
    onPick(emoji);
    setOpen(false);
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={triggerClassName}
          title={title}
          aria-label={ariaLabel}
        >
          <SmilePlus className="size-4" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        container={portalContainer}
        className="w-80 overflow-hidden p-0"
      >
        <EmojiPickerPanel key={opening} onPick={handlePick} />
      </PopoverContent>
    </Popover>
  );
}

function initialNavId(frequentlyUsed: readonly string[]): NavTargetId {
  return frequentlyUsed.length > 0
    ? FREQUENTLY_USED_SECTION_ID
    : "smileys-emotion";
}

/** Mounted on open, unmounted on close, so mount is the place to read recents and focus search. */
export function EmojiPickerPanel({
  onPick,
  autoFocus = true,
  wrapCategories = false,
}: {
  onPick: (emoji: string) => void;
  autoFocus?: boolean;
  wrapCategories?: boolean;
}) {
  const t = useTranslations("Components.EmojiPicker");
  const [query, setQuery] = useState("");
  const frequentlyUsed = useFrequentlyUsedEmojis();
  const [activeNavId, setActiveNavId] = useState<NavTargetId>(() =>
    initialNavId(frequentlyUsed),
  );
  const [scrollRequest, setScrollRequest] = useState<{
    sectionId: Exclude<NavTargetId, typeof SEARCH_NAV_ID>;
    seq: number;
  } | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const sectionRefs = useRef<Map<string, HTMLElement>>(new Map());
  const maxHeightPx = useEmojiPickerMaxHeight();

  const categories = listEmojiCategories();
  const categoryLabelById = new Map(
    categories.map((category) => [category.id, category.messageKey]),
  );
  const trimmedQuery = query.trim();
  const isSearching = trimmedQuery.length > 0;
  const searchResults = isSearching ? searchEmojiCatalog(trimmedQuery) : [];
  const sections = isSearching
    ? []
    : listEmojiCatalogSections({ frequentlyUsed });
  const showFrequentlyUsedNav = frequentlyUsed.length > 0;

  function focusSearch() {
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
  }

  useFocusWhen(searchInputRef, autoFocus, { deferToFrame: true });

  useScrollIntoViewWhen(
    () =>
      scrollRequest ? sectionRefs.current.get(scrollRequest.sectionId) : null,
    !isSearching && scrollRequest !== null,
    {
      block: "start",
      behavior: "smooth",
      respectReducedMotion: true,
      resetKey: scrollRequest?.seq,
    },
  );

  function handleScrollToSection(sectionId: NavTargetId) {
    if (sectionId === SEARCH_NAV_ID) {
      setActiveNavId(SEARCH_NAV_ID);
      focusSearch();
      return;
    }
    setQuery("");
    setActiveNavId(sectionId);
    setScrollRequest((prev) => ({
      sectionId,
      seq: (prev?.seq ?? 0) + 1,
    }));
  }

  const resolvedActiveNavId = isSearching ? SEARCH_NAV_ID : activeNavId;

  return (
    <div
      style={{ maxHeight: maxHeightPx }}
      className="flex max-h-full flex-col overflow-hidden"
    >
      <nav
        aria-label={t("categoriesLabel")}
        className={cn(
          "app-scrollbar border-border flex shrink-0 gap-0.5 overflow-x-auto border-b px-1.5 py-1",
          wrapCategories && "flex-wrap overflow-x-visible [&>button]:size-7",
        )}
      >
        <NavButton
          label={t("searchPlaceholder")}
          active={resolvedActiveNavId === SEARCH_NAV_ID}
          onClick={() => handleScrollToSection(SEARCH_NAV_ID)}
        >
          🔍
        </NavButton>
        {showFrequentlyUsedNav ? (
          <NavButton
            label={t("frequentlyUsed")}
            active={resolvedActiveNavId === FREQUENTLY_USED_SECTION_ID}
            onClick={() => handleScrollToSection(FREQUENTLY_USED_SECTION_ID)}
          >
            {FREQUENTLY_USED_NAV_EMOJI}
          </NavButton>
        ) : null}
        {categories.map((category) => (
          <NavButton
            key={category.id}
            label={t(`categories.${category.messageKey}`)}
            active={resolvedActiveNavId === category.id}
            onClick={() => handleScrollToSection(category.id)}
          >
            {category.navEmoji}
          </NavButton>
        ))}
      </nav>

      <div className="border-border border-b p-2">
        <Input
          ref={searchInputRef}
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            if (event.target.value.trim().length > 0) {
              setActiveNavId(SEARCH_NAV_ID);
            }
          }}
          placeholder={t("searchPlaceholder")}
          aria-label={t("searchPlaceholder")}
          className="h-8"
        />
      </div>

      <div className="app-scrollbar min-h-[7.5rem] flex-1 touch-pan-y overflow-y-auto overscroll-contain p-2">
        {isSearching ? (
          searchResults.length === 0 ? (
            <p className="text-muted-foreground px-1 py-6 text-center text-sm">
              {t("noResults")}
            </p>
          ) : (
            <div className="grid grid-cols-8 gap-0.5">
              {searchResults.map((entry) => (
                <EmojiGridButton
                  key={entry.emoji}
                  entry={entry}
                  onPick={onPick}
                />
              ))}
            </div>
          )
        ) : (
          <div className="flex flex-col gap-3">
            {sections.map((section) => {
              const messageKey =
                section.categoryId === null
                  ? null
                  : categoryLabelById.get(section.categoryId);
              const heading =
                section.id === FREQUENTLY_USED_SECTION_ID || !messageKey
                  ? t("frequentlyUsed")
                  : t(`categories.${messageKey}`);

              return (
                <section
                  key={section.id}
                  ref={(node) => {
                    if (node) sectionRefs.current.set(section.id, node);
                    else sectionRefs.current.delete(section.id);
                  }}
                  className="[content-visibility:auto]"
                >
                  <h3 className="text-muted-foreground mb-1 px-1 text-xs font-medium">
                    {heading}
                  </h3>
                  <div className="grid grid-cols-8 gap-0.5">
                    {section.emojis.map((entry) => (
                      <EmojiGridButton
                        key={entry.emoji}
                        entry={entry}
                        onPick={onPick}
                      />
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
