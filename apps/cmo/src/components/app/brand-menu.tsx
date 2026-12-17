"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import {
  ArrowUpRight,
  Binoculars,
  Brain,
  ChevronRight,
  Images,
  LayoutGrid,
  type LucideIcon,
  Mail,
  Megaphone,
  Search,
  Target,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { useCallback, useId, useRef, useState } from "react";
import { useEventListener } from "../../hooks/effects/use-event-listener";
import { usePopupPresence } from "../../hooks/effects/use-popup-presence";
import type { View } from "../../lib/views";
import { hostOf } from "../brand-profile";
import { BusinessMark, businessDisplayName } from "../business-mark";
import { ViewLink } from "./view-link";

/** What Cuso works from and on: the brand's own pages, previously behind the brand's name, now grouped in Tools. */
const GROUPS = [
  {
    title: "Brand",
    links: [
      ["brain", "Brand Brain", Brain],
      ["strategy", "Strategy", Target],
    ],
  },
  {
    title: "Research",
    links: [
      ["competitors", "Competitors", Binoculars],
      ["trends", "Trends", TrendingUp],
    ],
  },
  {
    title: "Publishing",
    links: [
      ["seo", "SEO", Search],
      ["newsletter", "Newsletter", Mail],
      ["pictures", "Generated content", Images],
    ],
  },
  {
    title: "Advertising",
    links: [
      ["ads", "Ads", Megaphone],
      ["budget", "Ad budget", Wallet],
    ],
  },
] as const satisfies readonly {
  title: string;
  links: readonly (readonly [View, string, LucideIcon])[];
}[];
export const BRAND_PAGES = GROUPS.map((group) => group.links).flat();
const BRAND_VIEWS: ReadonlySet<View> = new Set(
  BRAND_PAGES.map(([view]) => view),
);

/** True on a page the brand menu holds. */
function isBrandPage(view: View): boolean {
  return BRAND_VIEWS.has(view);
}

export function BrandIdentity({
  overview,
  onSearch,
}: {
  overview: CmoOverview;
  onSearch: () => void;
}) {
  return (
    <>
      <a
        className="brand"
        href={overview.websiteUrl}
        target="_blank"
        rel="noreferrer"
      >
        <BusinessMark overview={overview} size={36} />
        <span className="brand-name">
          <b>{businessDisplayName(overview)}</b>
          <span>
            {hostOf(overview.websiteUrl)}
            <ArrowUpRight size={12} aria-hidden="true" />
          </span>
        </span>
      </a>
      <button
        className="app-search-trigger"
        type="button"
        onClick={onSearch}
        aria-label="Search"
        title="Search (⌘ K or Ctrl K)"
        aria-keyshortcuts="Meta+k Control+k"
        aria-haspopup="dialog"
      >
        <Search size={19} aria-hidden="true" />
      </button>
    </>
  );
}

interface ToolsMenuProps {
  mobile?: boolean;
  view: View;
  onSelect: (view: View) => void;
}

/**
 * The business at the head of the sidebar (and a phone's top bar) as a menu
 * button: it opens the brand's pages and the site. It reads as the page you
 * are on while one of them is open. Tools now owns this menu behavior,
 * leaving the business identity as a direct link to the site.
 */
export function ToolsMenu({ mobile, view, onSelect }: ToolsMenuProps) {
  const [open, setOpen] = useState(false);
  // Opened from the keyboard, the first page takes focus; from a pointer the
  // menu itself does, so no ring shows until a key moves it.
  const [fromKeys, setFromKeys] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const present = usePopupPresence(open, menuRef);
  const focusMenu = useCallback(
    (menu: HTMLDivElement | null) => {
      menuRef.current = menu;
      if (!open) return;
      const first = menu?.querySelector<HTMLElement>("[role=menuitem]");
      (fromKeys ? first : menu)?.focus();
    },
    [fromKeys, open],
  );

  const close = (focusButton: boolean) => {
    setOpen(false);
    if (focusButton) button.current?.focus();
  };

  useEventListener("document", "pointerdown", (event) => {
    if (open && !root.current?.contains(event.target as Node)) close(false);
  });

  const onMenuKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [
      ...(event.currentTarget.querySelectorAll<HTMLElement>(
        "[role=menuitem]",
      ) ?? []),
    ];
    // From the menu itself (opened by a pointer), the arrows start at an end.
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = at < 0 && step < 0 ? items.length - 1 : at + step;
      items[(next + items.length) % items.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      (event.key === "Home" ? items[0] : items.at(-1))?.focus();
    } else if (event.key === "Tab") {
      close(false);
    }
  };

  return (
    <div className="tools" ref={root}>
      <button
        ref={button}
        type="button"
        className={
          mobile
            ? open || isBrandPage(view)
              ? "tab active"
              : "tab"
            : "tools-button"
        }
        data-active={isBrandPage(view) ? "" : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={(event) => {
          setFromKeys(event.detail === 0);
          setOpen((value) => !value);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            setFromKeys(true);
            setOpen(true);
          }
        }}
      >
        {mobile ? (
          <span className="tab-icon">
            <LayoutGrid size={20} aria-hidden="true" />
          </span>
        ) : null}
        Tools
        {!mobile ? <ChevronRight size={16} aria-hidden="true" /> : null}
      </button>
      {present ? (
        <div
          inert={!open}
          id={menuId}
          role="menu"
          aria-label="Tools"
          className="tools-menu"
          tabIndex={-1}
          ref={focusMenu}
          onKeyDown={onMenuKey}
          onBlur={(event) => {
            if (
              event.relatedTarget &&
              !root.current?.contains(event.relatedTarget)
            )
              close(false);
          }}
        >
          {GROUPS.map(({ title: label, links }) => (
            <div key={label} role="group" aria-label={label}>
              <div className="note" aria-hidden="true">
                {label}
              </div>
              {links.map(([id, label, Icon]) => (
                <ViewLink
                  key={id}
                  view={id}
                  role="menuitem"
                  tabIndex={-1}
                  open={(next) => {
                    close(false);
                    onSelect(next);
                  }}
                  aria-current={view === id ? "page" : undefined}
                >
                  <Icon size={16} aria-hidden="true" />
                  {label}
                </ViewLink>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
