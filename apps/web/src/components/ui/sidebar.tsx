"use client";

import * as React from "react";
import { Slot as SlotPrimitive } from "radix-ui";
import { VariantProps, cva } from "class-variance-authority";

import { useIsMobile } from "@/hooks/use-mobile";
import {
  SIDEBAR_BOOT_STOP_GLOBAL,
  SIDEBAR_COMPACT_MEDIA_QUERY,
  SIDEBAR_USER_WIDTH_VAR,
  parseSidebarStateCookieHeader,
  serializeSidebarStateCookie,
} from "@/lib/ui-preferences/sidebar-state";
import { cn } from "@/lib/utils";
import { isEditableKeyboardTarget } from "@/lib/utils/is-editable-keyboard-target";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  SIDEBAR_HIDE_TRANSITION,
  SIDEBAR_ROW_CLASS,
} from "@/components/ui/sidebar-classes";
import { useUiMessages } from "@/components/ui/use-ui-messages";

const SIDEBAR_WIDTH = "14rem";
const SIDEBAR_WIDTH_MOBILE = "18rem";
const SIDEBAR_KEYBOARD_SHORTCUT = "b";

type SidebarContextProps = {
  state: "expanded" | "collapsed";
  open: boolean;
  setOpen: (open: boolean) => void;
  openMobile: boolean;
  setOpenMobile: (open: boolean) => void;
  isMobile: boolean;
  isCompact: boolean;
  toggleSidebar: () => void;
};

const SidebarContext = React.createContext<SidebarContextProps | null>(null);

/**
 * Whether the window is too narrow to spend 14rem on the sidebar.
 *
 * `useLayoutEffect`, not `useEffect`: the boot script has already collapsed the
 * streamed markup, and React must agree before paint or the sidebar expands for
 * a frame on the way past.
 */
function useIsSidebarCompact() {
  const [isCompact, setIsCompact] = React.useState(false);

  // Effect is necessary: subscribes to an external system (media query).
  React.useLayoutEffect(() => {
    // Same string the boot script evaluates, so the pre-paint pass and React
    // cannot land on opposite sides of the breakpoint.
    const mql = window.matchMedia(SIDEBAR_COMPACT_MEDIA_QUERY);
    const onChange = () => setIsCompact(mql.matches);

    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  return isCompact;
}

function useSidebar() {
  const context = React.useContext(SidebarContext);
  if (!context) {
    throw new Error("useSidebar must be used within a SidebarProvider.");
  }

  return context;
}

function SidebarProvider({
  defaultOpen = true,
  open: openProp,
  onOpenChange: setOpenProp,
  className,
  style,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const isMobile = useIsMobile();
  const [openMobile, setOpenMobile] = React.useState(false);

  // This is the internal state of the sidebar.
  // We use openProp and setOpenProp for control from outside the component.
  // SSR / hydration always start from `defaultOpen` so the sync Instant Nav
  // shell does not need `cookies()`. The boot script (`SidebarBootScript`)
  // applies the persisted preference to the streamed markup before paint; this
  // `useLayoutEffect` hands the same value to React once it hydrates.
  const [_open, _setOpen] = React.useState(defaultOpen);
  // Opening the sidebar on a narrow window is a look at it, not a change of
  // preference: it lasts until the window grows again and never reaches the
  // cookie, so a laptop is not left collapsed by a detour through a small one.
  const [compactOpen, setCompactOpen] = React.useState(false);
  const isCompact = useIsSidebarCompact();
  const open = openProp ?? (isCompact ? compactOpen : _open);
  const setOpen = React.useCallback(
    (value: boolean | ((value: boolean) => boolean)) => {
      const openState = typeof value === "function" ? value(open) : value;

      if (isCompact && !setOpenProp) {
        setCompactOpen(openState);
        return;
      }

      if (setOpenProp) {
        setOpenProp(openState);
      } else {
        _setOpen(openState);
      }

      // This sets the cookie to keep the sidebar state.
      document.cookie = serializeSidebarStateCookie(openState);
    },
    [setOpenProp, open, isCompact],
  );

  // Effect is necessary: the next narrow window starts hidden again.
  React.useEffect(() => {
    if (!isCompact) {
      setCompactOpen(false);
    }
  }, [isCompact]);

  React.useLayoutEffect(() => {
    // React now owns the sidebar attributes, so retire the boot observer —
    // including when `open` is controlled and there is no cookie to read.
    (
      window as typeof window & {
        [SIDEBAR_BOOT_STOP_GLOBAL]?: () => void;
      }
    )[SIDEBAR_BOOT_STOP_GLOBAL]?.();

    if (openProp !== undefined) {
      return;
    }

    const persisted = parseSidebarStateCookieHeader(document.cookie);

    if (persisted !== null) {
      _setOpen(persisted);
    }
  }, [openProp]);

  // Helper to toggle the sidebar.
  const toggleSidebar = React.useCallback(() => {
    return isMobile ? setOpenMobile((open) => !open) : setOpen((open) => !open);
  }, [isMobile, setOpen, setOpenMobile]);

  // Adds a keyboard shortcut to toggle the sidebar. Phones have no sidebar to
  // toggle: their menu is a page.
  React.useEffect(() => {
    if (isMobile) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === SIDEBAR_KEYBOARD_SHORTCUT &&
        (event.metaKey || event.ctrlKey)
      ) {
        if (isEditableKeyboardTarget(event.target)) {
          return;
        }
        event.preventDefault();
        toggleSidebar();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isMobile, toggleSidebar]);

  // We add a state so that we can do data-state="expanded" or "collapsed".
  // Desktop sidebar state is strictly controlled by `open`, which already
  // folds in the compact-window default.
  const state = open ? "expanded" : "collapsed";

  const contextValue = React.useMemo<SidebarContextProps>(
    () => ({
      state,
      open,
      setOpen,
      isMobile,
      isCompact,
      openMobile,
      setOpenMobile,
      toggleSidebar,
    }),
    [
      state,
      open,
      setOpen,
      isMobile,
      isCompact,
      openMobile,
      setOpenMobile,
      toggleSidebar,
    ],
  );

  return (
    <SidebarContext.Provider value={contextValue}>
      <TooltipProvider delayDuration={0}>
        <div
          data-slot="sidebar-wrapper"
          style={
            {
              // The reader's dragged width, set on `<html>` before paint.
              "--sidebar-width": `var(${SIDEBAR_USER_WIDTH_VAR}, ${SIDEBAR_WIDTH})`,
              ...style,
            } as React.CSSProperties
          }
          className={cn(
            "group/sidebar-wrapper has-data-[variant=inset]:bg-sidebar flex min-h-dvh w-full",
            className,
          )}
          {...props}
        >
          {children}
        </div>
      </TooltipProvider>
    </SidebarContext.Provider>
  );
}

function Sidebar({
  side = "left",
  variant = "sidebar",
  collapsible = "offcanvas",
  mobileTriggerId,
  className,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  side?: "left" | "right";
  variant?: "sidebar" | "floating" | "inset";
  collapsible?: "offcanvas" | "none";
  mobileTriggerId?: string;
}) {
  const { isMobile, state, openMobile, setOpenMobile } = useSidebar();
  const t = useUiMessages();

  const mobileOpener = React.useRef<HTMLElement | null>(null);

  if (collapsible === "none") {
    return (
      <div
        data-slot="sidebar"
        className={cn(
          "bg-sidebar text-sidebar-foreground flex h-full w-(--sidebar-width) flex-col",
          className,
        )}
        {...props}
      >
        {children}
      </div>
    );
  }

  if (isMobile) {
    return (
      <Sheet open={openMobile} onOpenChange={setOpenMobile} {...props}>
        <SheetContent
          data-sidebar="sidebar"
          data-slot="sidebar"
          data-mobile="true"
          className="bg-sidebar text-sidebar-foreground w-(--sidebar-width) p-0 [&>button]:hidden"
          style={
            {
              "--sidebar-width": SIDEBAR_WIDTH_MOBILE,
            } as React.CSSProperties
          }
          side={side}
          onOpenAutoFocus={() => {
            const active = document.activeElement;
            mobileOpener.current =
              active instanceof HTMLElement && active.matches("button")
                ? active
                : null;
          }}
          onCloseAutoFocus={() => {
            mobileOpener.current?.focus();
            if (
              document.activeElement !== mobileOpener.current &&
              mobileTriggerId
            ) {
              document.getElementById(mobileTriggerId)?.focus();
            }
          }}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>{t("sidebarTitle")}</SheetTitle>
            <SheetDescription>{t("sidebarDescription")}</SheetDescription>
          </SheetHeader>
          <div className="flex size-full flex-col">{children}</div>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Sheet {...props}>
      <div
        className="group peer text-sidebar-foreground hidden md:block"
        data-state={state}
        data-collapsible={state === "collapsed" ? collapsible : ""}
        // Read by the boot script, which cannot recover the mode from
        // `data-collapsible` while the sidebar is still expanded.
        data-collapsible-mode={collapsible}
        data-variant={variant}
        data-side={side}
        data-slot="sidebar"
        // The boot script may already have collapsed this markup.
        suppressHydrationWarning
      >
        {/* This is what handles the sidebar gap on desktop */}
        <div
          data-slot="sidebar-gap"
          className={cn(
            // The gap's width is the hide animation: it gives the page its
            // width back as the panel slides out. A reader who asks for less
            // motion gets the end state on the next frame instead — the
            // geometry is identical either way, only the travel goes.
            // Dragging the edge sets `data-resizing`: the width follows the
            // pointer, so it must not ease behind it.
            `relative w-(--sidebar-width) max-lg:w-0 bg-transparent transition-[width] ${SIDEBAR_HIDE_TRANSITION} group-data-[resizing=true]/sidebar-wrapper:transition-none`,
            "group-data-[collapsible=offcanvas]:w-0",
            "group-data-[side=right]:rotate-180",
          )}
        />
        <div
          data-slot="sidebar-container"
          className={cn(
            // `visibility` takes the hidden panel's rows out of the tab order
            // and the accessibility tree even before React hydrates, when the
            // boot script is what hid it. Transitioned, it flips only once
            // the panel has slid out, and before it slides back in.
            `fixed inset-y-0 z-10 max-lg:z-40 hidden h-dvh w-(--sidebar-width) overflow-x-hidden transition-[left,right,width,visibility] ${SIDEBAR_HIDE_TRANSITION} group-data-[collapsible=offcanvas]:invisible group-data-[resizing=true]/sidebar-wrapper:transition-none md:flex`,
            side === "left"
              ? "left-0 group-data-[collapsible=offcanvas]:left-[calc(var(--sidebar-width)*-1)]"
              : "right-0 group-data-[collapsible=offcanvas]:right-[calc(var(--sidebar-width)*-1)]",
            // Adjust the padding for floating and inset variants.
            variant === "floating" || variant === "inset"
              ? "p-2"
              : "group-data-[side=left]:border-r group-data-[side=right]:border-l",
            className,
          )}
          // Off-canvas is only off-screen: a hidden sidebar must not keep its
          // rows in the tab order.
          inert={state === "collapsed"}
          {...props}
        >
          <div
            data-sidebar="sidebar"
            data-slot="sidebar-inner"
            className="bg-sidebar group-data-[variant=floating]:border-sidebar-border flex size-full flex-col group-data-[variant=floating]:rounded-lg group-data-[variant=floating]:border"
          >
            {children}
          </div>
        </div>
      </div>
    </Sheet>
  );
}

function SidebarHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-header"
      data-sidebar="header"
      className={cn("flex flex-col gap-2 p-2", className)}
      {...props}
    />
  );
}

function SidebarFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-footer"
      data-sidebar="footer"
      className={cn("flex flex-col gap-2 p-2", className)}
      {...props}
    />
  );
}

function SidebarSeparator({
  className,
  ...props
}: React.ComponentProps<typeof Separator>) {
  return (
    <Separator
      data-slot="sidebar-separator"
      data-sidebar="separator"
      className={cn("bg-sidebar-border mx-0 w-full", className)}
      {...props}
    />
  );
}

function SidebarContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof ScrollArea>) {
  return (
    // An overlay scrollbar, not the native one: a native scrollbar takes its
    // width out of the rows, so they widened whenever a filter shortened the
    // list and the scrollbar went away. Radix floats the thumb over the rows'
    // right padding and shows it only while the list scrolls; scrolling
    // itself stays native. The edge fade belongs on the viewport, the element
    // that scrolls.
    <ScrollArea
      type="scroll"
      shrinkContent
      data-slot="sidebar-content"
      data-sidebar="content"
      className={cn(
        "min-h-0 flex-1 *:data-[slot=scroll-area-viewport]:scroll-edge-y",
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-col gap-2">{children}</div>
    </ScrollArea>
  );
}

function SidebarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-group"
      data-sidebar="group"
      className={cn("relative flex w-full min-w-0 flex-col p-2", className)}
      {...props}
    />
  );
}

function SidebarGroupContent({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-group-content"
      data-sidebar="group-content"
      className={cn("w-full text-base md:text-sm", className)}
      {...props}
    />
  );
}

function SidebarMenu({ className, ...props }: React.ComponentProps<"ul">) {
  return (
    <ul
      data-slot="sidebar-menu"
      data-sidebar="menu"
      className={cn("flex w-full min-w-0 flex-col gap-1", className)}
      {...props}
    />
  );
}

function SidebarMenuItem({ className, ...props }: React.ComponentProps<"li">) {
  return (
    <li
      data-slot="sidebar-menu-item"
      data-sidebar="menu-item"
      className={cn("group/menu-item relative", className)}
      {...props}
    />
  );
}

/**
 * The leading slot of a **Sidebar row** (CONTEXT.md).
 *
 * A 24px box whose left edge is fixed, so whatever it holds starts on the
 * sidebar's leading axis 28px from its left edge: the button's `px-2` puts it
 * there. Every mark a row can
 * carry fits inside it with room to spare — a 14px nav or Channel kind glyph,
 * a 20px avatar — so none of them has to know the axis, and the label after
 * it starts on one column at 48px. The box stays 24px though nothing fills
 * it: it is the column the label is measured from, and marks are free to
 * change size inside it without moving the names.
 *
 * It also sizes a bare icon, 14px with a pointer and 16px on the phone
 * sheet, so a list hands it an icon without a size and cannot drift from the
 * row's density. The rule is wrapped in `:where()`, which takes its
 * specificity to zero: a mark that names its own size — a 20px face —
 * keeps it.
 *
 * `min-w-6` rather than a hard `size-6`, because one mark says something a
 * single face cannot: a group Direct's stack of up to three faces. It grows
 * the box to the right, off the same left edge, so the first face still sits
 * on the axis and only that row's name starts later. A hard box clipped
 * nothing — the stack simply ran out of it and over the name beside it.
 *
 * It lives here rather than in each list because each list building its own
 * box by hand is exactly how a room's mark drifted 2px off the nav icons'
 * line and the account face 4px off both.
 */
function SidebarRowSlot({
  className,
  tile = false,
  ...props
}: React.ComponentProps<"span"> & {
  /**
   * The mark is an avatar drawn as a tile at the icon's size, as a project's
   * is, rather than as a 20px face. These rules outrank the avatar's own size
   * and rounding, unlike the icon's `:where()`. The ring keeps the tile's edge
   * on the current row, whose fill is the same grey as an initial's tile.
   */
  tile?: boolean;
}) {
  return (
    <span
      data-slot="sidebar-row-slot"
      className={cn(
        "inline-flex h-6 min-w-6 shrink-0 items-center justify-center [:where(&>svg)]:size-4 md:[:where(&>svg)]:size-3.5",
        tile &&
          "[&>[data-slot=avatar]]:ring-sidebar-border [&>[data-slot=avatar]]:size-4 [&>[data-slot=avatar]]:rounded [&>[data-slot=avatar]]:ring-1 md:[&>[data-slot=avatar]]:size-3.5 [&_[data-slot=avatar-fallback]]:rounded [&_[data-slot=avatar-fallback]]:text-2xs",
        className,
      )}
      {...props}
    />
  );
}

/**
 * A pressable **Sidebar row** (GLOSSARY.md): the row shape from
 * `sidebar-classes.ts`, plus the rest state, hover, focus and selection that
 * go with being pressable.
 */
const sidebarMenuButtonVariants = cva(
  `peer/menu-button ${SIDEBAR_ROW_CLASS} press overflow-hidden rounded-md text-left text-base outline-hidden ring-sidebar-ring hover:bg-sidebar-hover hover:text-sidebar-accent-foreground focus-visible:ring-2 active:bg-sidebar-accent active:text-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-50 group-has-data-[sidebar=menu-action]/menu-item:pr-8 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-[active=true]:bg-sidebar-accent data-[active=true]:font-medium data-[active=true]:text-sidebar-accent-foreground data-[active=true]:hover:bg-sidebar-accent md:text-sm [&>span:last-child]:truncate`,
  {
    variants: {
      variant: {
        default: "hover:bg-sidebar-hover hover:text-sidebar-accent-foreground",
        // A `0 0 0 1px` shadow is `ring-1`. Do not wrap the token in `hsl()`:
        // ours are full `hsla()` colors, not bare HSL triplets as in upstream
        // shadcn, so `hsl(hsla(...))` is invalid and the outline never draws.
        outline:
          "bg-background ring-sidebar-border hover:bg-sidebar-hover hover:text-sidebar-accent-foreground hover:ring-sidebar-accent ring-1",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function SidebarMenuButton({
  asChild = false,
  isActive = false,
  variant = "default",
  lines = 1,
  className,
  ...props
}: React.ComponentProps<"button"> & {
  asChild?: boolean;
  isActive?: boolean;
  /**
   * A row allowed a second line (GLOSSARY.md, "Sidebar row") releases the
   * one-line height down to the floor `SIDEBAR_ROW_CLASS` keeps, so no list
   * names a row height of its own; its hover covers both lines.
   */
  lines?: 1 | 2;
} & VariantProps<typeof sidebarMenuButtonVariants>) {
  const Comp = asChild ? SlotPrimitive.Slot : "button";

  return (
    <Comp
      data-slot="sidebar-menu-button"
      data-sidebar="menu-button"
      data-active={isActive}
      data-row-lines={lines === 2 ? "2" : undefined}
      className={cn(
        sidebarMenuButtonVariants({ variant }),
        lines === 2 && "h-auto py-1 md:h-auto",
        className,
      )}
      {...props}
    />
  );
}

function SidebarMenuSub({ className, ...props }: React.ComponentProps<"ul">) {
  return (
    <ul
      data-slot="sidebar-menu-sub"
      data-sidebar="menu-sub"
      className={cn(
        "border-sidebar-border mx-3.5 flex min-w-0 translate-x-px flex-col gap-1 border-l px-2.5 py-0.5",
        className,
      )}
      {...props}
    />
  );
}

function SidebarMenuSubItem({
  className,
  ...props
}: React.ComponentProps<"li">) {
  return (
    <li
      data-slot="sidebar-menu-sub-item"
      data-sidebar="menu-sub-item"
      className={cn("group/menu-sub-item relative", className)}
      {...props}
    />
  );
}

function SidebarMenuSubButton({
  asChild = false,
  size = "md",
  isActive = false,
  className,
  ...props
}: React.ComponentProps<"a"> & {
  asChild?: boolean;
  size?: "sm" | "md";
  isActive?: boolean;
}) {
  const Comp = asChild ? SlotPrimitive.Slot : "a";

  return (
    <Comp
      data-slot="sidebar-menu-sub-button"
      data-sidebar="menu-sub-button"
      data-size={size}
      data-active={isActive}
      className={cn(
        "text-sidebar-foreground ring-sidebar-ring hover:bg-sidebar-hover hover:text-sidebar-accent-foreground active:bg-sidebar-accent active:text-sidebar-accent-foreground [&>svg]:text-sidebar-accent-foreground flex h-7 min-w-0 -translate-x-px items-center gap-2 overflow-hidden rounded-md px-2 outline-hidden focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&>span:last-child]:truncate [&>svg]:size-4 [&>svg]:shrink-0",
        "data-[active=true]:bg-sidebar-accent data-[active=true]:text-sidebar-accent-foreground data-[active=true]:hover:bg-sidebar-accent",
        size === "sm" && "text-xs",
        size === "md" && "text-sm",
        className,
      )}
      {...props}
    />
  );
}

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarMenuSubButton,
  SidebarRowSlot,
  SidebarProvider,
  SidebarSeparator,
  useSidebar,
};
