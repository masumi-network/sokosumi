"use client";

import { House } from "lucide-react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";
import { CHAT_WELCOME_PATH } from "@/app/chat/utils/chat-route-base";
import { useNavPathname } from "@/components/navigation-progress.client";
import { RestingIntentLink } from "@/components/resting-intent-link";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRowSlot,
} from "@/components/ui/sidebar";
import {
  SIDEBAR_ROW_LABEL_CLASS,
  SIDEBAR_ROW_LINK_CLASS,
} from "@/components/ui/sidebar-classes";
import { type SidebarSection, sidebarSection } from "./sidebar-sections";

const PanelContext = createContext<{
  section: SidebarSection;
  selectSection: (section: SidebarSection) => void;
} | null>(null);

export function SidebarPanelProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const navPathname = useNavPathname();
  const [selection, setSelection] = useState<{
    pathname: string;
    section: SidebarSection | null;
  }>({ pathname, section: null });

  // A committed route change (including Back/Forward) starts from its own panel.
  if (selection.pathname !== pathname) {
    setSelection({ pathname, section: null });
  }

  const section =
    (selection.pathname === pathname ? selection.section : null) ??
    sidebarSection(navPathname) ??
    "chats";
  const value = useMemo(
    () => ({
      section,
      selectSection: (nextSection: SidebarSection) =>
        setSelection({ pathname, section: nextSection }),
    }),
    [pathname, section],
  );

  return <PanelContext value={value}>{children}</PanelContext>;
}

export function useSidebarPanel() {
  const context = useContext(PanelContext);
  const pathname = useNavPathname();
  return (
    context ?? {
      section: sidebarSection(pathname) ?? "chats",
      selectSection: undefined,
    }
  );
}

/** Keep chat subscriptions and disclosure state mounted across sections. */
export function SidebarContextPanel({
  chats,
  children,
}: {
  chats: ReactNode;
  children: ReactNode;
}) {
  const { section } = useSidebarPanel();
  const showChats = section === "chats";

  return (
    <div id="app-sidebar-panel">
      <div hidden={showChats}>{children}</div>
      <div hidden={!showChats}>
        <SidebarChatHome />
        {chats}
      </div>
    </div>
  );
}

function SidebarChatHome() {
  const t = useTranslations("App.Sidebar.Content.MenuItems");
  const isActive = useNavPathname() === CHAT_WELCOME_PATH;

  return (
    <SidebarGroup>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton asChild isActive={isActive}>
            <RestingIntentLink
              href={CHAT_WELCOME_PATH}
              prefetchContent={!isActive}
              aria-current={isActive ? "page" : undefined}
              className={SIDEBAR_ROW_LINK_CLASS}
            >
              <SidebarRowSlot aria-hidden>
                <House aria-hidden />
              </SidebarRowSlot>
              <span className={SIDEBAR_ROW_LABEL_CLASS}>{t("home")}</span>
            </RestingIntentLink>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}
