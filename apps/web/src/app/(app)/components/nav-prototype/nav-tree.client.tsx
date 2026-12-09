"use client";

/**
 * PROTOTYPE variant A: one sidebar column. Every rail section is a
 * collapsible heading with its pages beneath it; the rail only shows while
 * the sidebar is hidden.
 */
import { ChevronRight, MessageCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRowSlot,
} from "@/components/ui/sidebar";
import { SIDEBAR_ROW_LABEL_CLASS } from "@/components/ui/sidebar-classes";
import { cn } from "@/lib/utils";
import MenuItems from "../sidebar/components/menu-items";
import {
  NAV_GROUPS,
  type SidebarSection,
} from "../sidebar/components/sidebar-sections";
import { type DestinationAccess, treeStore } from "./nav-variant";

export function NavTree({
  current,
  chats,
  access,
}: {
  current: SidebarSection;
  chats: ReactNode;
  access: DestinationAccess;
}) {
  const t = useTranslations("App.Sidebar.Content.MenuItems");
  const nav = useTranslations("App.Channels.MobileNav");
  const toggled = treeStore.use();
  const sections = [
    ...NAV_GROUPS.map(({ id, Icon }) => ({
      id: id as SidebarSection,
      Icon,
      label: t(`groups.${id}`),
    })),
    // Last: the room list is long and scrolls, the page groups are short.
    { id: "chats" as const, Icon: MessageCircle, label: nav("chats") },
  ];

  return (
    <div className="flex flex-col pb-2">
      {sections.map(({ id, Icon, label }) => {
        const isCurrent = id === current;
        // Open by hand wins; otherwise the current section and Chats are open.
        const expanded = toggled[id] ?? (isCurrent || id === "chats");
        const bodyId = `nav-tree-${id}`;
        return (
          <section key={id} aria-label={label}>
            <SidebarGroup className="pb-0">
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={bodyId}
                    onClick={() =>
                      treeStore.set({ ...toggled, [id]: !expanded })
                    }
                    className="text-muted-foreground font-medium"
                  >
                    <SidebarRowSlot aria-hidden>
                      <Icon aria-hidden />
                    </SidebarRowSlot>
                    <span
                      className={cn(
                        SIDEBAR_ROW_LABEL_CLASS,
                        // A closed section that holds the page says so.
                        isCurrent && !expanded && "text-foreground",
                      )}
                    >
                      {label}
                    </span>
                    <ChevronRight
                      aria-hidden
                      className={cn(
                        "ms-auto size-3.5 shrink-0 transition-transform",
                        expanded && "rotate-90",
                      )}
                    />
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroup>
            {/* Hidden, not unmounted: the room list keeps its subscriptions. */}
            <div id={bodyId} hidden={!expanded} className="ps-3">
              {id === "chats" ? (
                chats
              ) : (
                <MenuItems
                  group={id}
                  newsletterEnabled={access.newsletterEnabled}
                  companyManage={access.companyManage}
                />
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
