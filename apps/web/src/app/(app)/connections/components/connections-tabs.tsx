"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, useRef } from "react";

import {
  SEGMENTED_TAB_TRIGGER_CLASS_NAME,
  SEGMENTED_TABS_LIST_CLASS_NAME,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import { useNormalizedQueryTab } from "@/hooks/effects/use-normalized-query-tab";
import { cn } from "@/lib/utils";

import { OAuthAuthorizedClients } from "./authorized-clients";

const ENABLED_TABS = ["connected-apps", "mcp"] as const;

interface ConnectionsTabsProps {
  mcpContent: ReactNode;
}

export function ConnectionsTabs({ mcpContent }: ConnectionsTabsProps) {
  const t = useTranslations("App.Connections");
  const [activeTab, setTab] = useNormalizedQueryTab(
    "tab",
    ENABLED_TABS,
    "connected-apps",
  );
  const appsTabRef = useRef<HTMLButtonElement>(null);
  const mcpTabRef = useRef<HTMLButtonElement>(null);

  // The empty apps list's "Set up MCP" leaves a panel that is about to hide,
  // so focus lands on the MCP tab; its panel is next in the Tab order.
  function showMcp() {
    void setTab("mcp");
    mcpTabRef.current?.focus();
  }

  return (
    <Tabs
      value={activeTab}
      onValueChange={(value: string) => {
        void setTab(value);
      }}
      className="flex flex-col gap-5"
    >
      <TabsList className={cn(SEGMENTED_TABS_LIST_CLASS_NAME, "w-fit")}>
        <TabsTrigger
          ref={appsTabRef}
          value="connected-apps"
          className={SEGMENTED_TAB_TRIGGER_CLASS_NAME}
        >
          {t("tabs.connectedApps")}
        </TabsTrigger>
        <TabsTrigger
          ref={mcpTabRef}
          value="mcp"
          className={SEGMENTED_TAB_TRIGGER_CLASS_NAME}
        >
          {t("tabs.mcp")}
        </TabsTrigger>
      </TabsList>

      <TabsContent value="connected-apps">
        <OAuthAuthorizedClients
          onSetUpMcp={showMcp}
          onFocusFallback={() => appsTabRef.current?.focus()}
        />
      </TabsContent>
      <TabsContent value="mcp">{mcpContent}</TabsContent>
    </Tabs>
  );
}
