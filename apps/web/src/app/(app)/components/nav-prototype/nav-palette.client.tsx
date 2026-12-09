"use client";

/**
 * PROTOTYPE variant D: ⌘K jumps to a page first. Pinned and recent pages on
 * top, then every page this reader may open, by section; the last row hands
 * the query to the existing search. Pinned pages also sit in the rail.
 */
import { House, MessageCircle, Search, Star } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { useOptionalHistorySearch } from "@/app/components/history-search-dialog-provider";
import { useProjectScope } from "@/app/components/project-scope/use-project-scope";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { cn } from "@/lib/utils";
import { destinationTarget } from "../sidebar/components/menu-items";
import {
  NAV_GROUPS,
  type SidebarDestination,
} from "../sidebar/components/sidebar-sections";
import {
  type DestinationAccess,
  pinnedStore,
  recentStore,
  togglePinned,
  useNavVariant,
  visibleDestinations,
} from "./nav-variant";
import { OPEN_NAV_PALETTE } from "./rail-pinned-pages.client";

export function NavPalette(access: DestinationAccess) {
  const variant = useNavVariant();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const t = useTranslations("App.Sidebar.Content.MenuItems");
  const nav = useTranslations("App.Channels.MobileNav");
  const router = useRouter();
  const { hrefFor } = useProjectScope();
  const historySearch = useOptionalHistorySearch();
  const pinned = pinnedStore.use();
  const recent = recentStore.use();

  // ⌘K is a window shortcut the existing search also binds; capture runs
  // first, so D's palette wins only in variant D.
  useEventListener(
    variant === "d" ? "window" : null,
    "keydown",
    (event) => {
      if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey))
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen((value) => !value);
    },
    { capture: true },
  );
  useEventListener(variant === "d" ? "window" : null, OPEN_NAV_PALETTE, () =>
    setOpen(true),
  );

  if (variant !== "d") return null;

  const pages = visibleDestinations(access);
  const byKey = (key: string) => pages.find((d) => d.key === key);
  const go = (href: string) => {
    setOpen(false);
    setQuery("");
    router.push(href);
  };

  const row = (d: SidebarDestination, prefix: string) => {
    const { Icon } = d;
    const label = t(d.labelKey);
    const isPinned = pinned.includes(d.key);
    return (
      <CommandItem
        key={`${prefix}-${d.key}`}
        value={`${prefix} ${t(`groups.${d.group}`)} ${label}`}
        onSelect={() => go(destinationTarget(d, hrefFor))}
      >
        <Icon aria-hidden />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="text-muted-foreground text-xs">
          {t(`groups.${d.group}`)}
        </span>
        <button
          type="button"
          aria-label={isPinned ? `Unpin ${label}` : `Pin ${label}`}
          aria-pressed={isPinned}
          className="hover:bg-quinary focus-visible:ring-ring rounded p-1 outline-none focus-visible:ring-2"
          onPointerDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.stopPropagation();
            togglePinned(d.key);
          }}
        >
          <Star
            aria-hidden
            className={cn("size-3.5", isPinned && "fill-current")}
          />
        </button>
      </CommandItem>
    );
  };

  const pinnedPages = pinned.flatMap((k) => byKey(k) ?? []);
  const recentPages = recent
    .filter((k) => !pinned.includes(k))
    .flatMap((k) => byKey(k) ?? [])
    .slice(0, 5);

  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      title="Jump to a page"
      description="Pages, pinned first. Search everything from the last row."
      commandProps={{ loop: true }}
    >
      <CommandInput
        placeholder="Jump to a page…"
        value={query}
        onValueChange={setQuery}
      />
      <CommandList>
        <CommandEmpty>No page matches.</CommandEmpty>
        {pinnedPages.length > 0 ? (
          <CommandGroup heading="Pinned">
            {pinnedPages.map((d) => row(d, "pinned"))}
          </CommandGroup>
        ) : null}
        {recentPages.length > 0 && !query ? (
          <CommandGroup heading="Recent">
            {recentPages.map((d) => row(d, "recent"))}
          </CommandGroup>
        ) : null}
        <CommandGroup heading={nav("chats")}>
          <CommandItem value="chats home" onSelect={() => go("/")}>
            <House aria-hidden />
            {t("home")}
          </CommandItem>
          <CommandItem value="chats all chats" onSelect={() => go("/chat")}>
            <MessageCircle aria-hidden />
            {nav("chats")}
          </CommandItem>
        </CommandGroup>
        {NAV_GROUPS.map(({ id }) => (
          <CommandGroup key={id} heading={t(`groups.${id}`)}>
            {pages.filter((d) => d.group === id).map((d) => row(d, "all"))}
          </CommandGroup>
        ))}
        {historySearch ? (
          <CommandGroup heading="Search">
            <CommandItem
              value={`search everything ${query}`}
              onSelect={() => {
                setOpen(false);
                historySearch.openHistorySearch();
              }}
            >
              <Search aria-hidden />
              Search chats, tasks and files…
            </CommandItem>
          </CommandGroup>
        ) : null}
      </CommandList>
    </CommandDialog>
  );
}
