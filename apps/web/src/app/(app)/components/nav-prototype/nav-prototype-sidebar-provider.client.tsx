"use client";

/**
 * PROTOTYPE: the app's SidebarProvider, told how each nav variant uses the
 * sidebar column. "current" and A pass straight through.
 * B: the column is a flyout over the page at every width.
 * C, D: the column holds content, not navigation, so it shows only in the
 * sections whose column is a list of things (Chats' rooms, Calendar's layers).
 */
import { usePathname } from "next/navigation";
import { type ComponentProps, useState } from "react";
import { SidebarProvider } from "@/components/ui/sidebar";
import { sidebarSection } from "../sidebar/components/sidebar-sections";
import { useNavVariant } from "./nav-variant";

export function NavPrototypeSidebarProvider(
  props: ComponentProps<typeof SidebarProvider>,
) {
  const variant = useNavVariant();
  const pathname = usePathname();
  const [hiddenByHand, setHiddenByHand] = useState(false);

  if (variant === "c" || variant === "d") {
    const section = sidebarSection(pathname);
    const contentColumn = section === "chats" || section === "calendar";
    return (
      <SidebarProvider
        {...props}
        data-nav-variant={variant}
        open={contentColumn && !hiddenByHand}
        onOpenChange={(open) => setHiddenByHand(!open)}
      />
    );
  }
  return (
    <SidebarProvider
      {...props}
      data-nav-variant={variant}
      forceCompact={variant === "b"}
    />
  );
}
