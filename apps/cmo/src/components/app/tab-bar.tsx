"use client";

import { CircleUserRound, LogOut, Plug, Settings, Users } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { useEventListener } from "../../hooks/effects/use-event-listener";
import { usePopupPresence } from "../../hooks/effects/use-popup-presence";
import { AGENT_NAME } from "../../lib/agent";
import type { View } from "../../lib/views";
import { ThemeToggle } from "../theme-toggle";
import { ToolsMenu } from "./brand-menu";
import { MAIN } from "./sidebar";
import { ViewLink } from "./view-link";

interface TabBarProps {
  view: View;
  onSelect: (view: View) => void;
  /** What needs the owner, counted on Today. */
  needs: number;
}

interface PhoneAccountProps {
  view: View;
  onSelect: (view: View) => void;
  manyCusos?: boolean;
  onConnectAgent: () => void;
  signOut?: () => Promise<void>;
}

/**
 * The phone's navigation: a bar at the bottom within the thumb's reach,
 * Today, Calendar and Results, and More for every other page in the original layout. Tools and Account now separate those destinations.
 */
export function TabBar({ view, onSelect, needs }: TabBarProps) {
  return (
    <nav className="tabbar" aria-label="Main">
      {/* The places an owner goes most; the rest sit under More in the original layout, and the chat floats over every page. */}
      {MAIN.map(([id, label, Icon]) => (
        <ViewLink
          key={id}
          view={id}
          open={onSelect}
          className={view === id ? "tab active" : "tab"}
          aria-current={view === id ? "page" : undefined}
        >
          <span className="tab-icon">
            <Icon size={20} aria-hidden="true" />
            {id === "today" && needs > 0 ? (
              <span className="count num" aria-label={`${needs} need you`}>
                {needs}
              </span>
            ) : null}
          </span>
          {label}
        </ViewLink>
      ))}
      <ToolsMenu mobile view={view} onSelect={onSelect} />
    </nav>
  );
}

export function PhoneAccount({
  view,
  onSelect,
  manyCusos = false,
  onConnectAgent,
  signOut,
}: PhoneAccountProps) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const present = usePopupPresence(open, menu);
  const more = useRef<HTMLButtonElement>(null);
  const focusMenu = useCallback(
    (element: HTMLDivElement | null) => {
      menu.current = element;
      if (open) element?.querySelector<HTMLElement>("a,button")?.focus();
    },
    [open],
  );

  useEventListener(open ? "document" : null, "pointerdown", (event) => {
    const target = event.target as Node;
    if (more.current?.contains(target) || menu.current?.contains(target))
      return;
    setOpen(false);
  });
  useEventListener(open ? "document" : null, "keydown", (event) => {
    if (event.key === "Tab") {
      const items = menu.current?.querySelectorAll<HTMLElement>("a,button");
      if (!items?.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
    if (event.key !== "Escape") return;
    more.current?.focus();
    setOpen(false);
  });

  const pick = (next: View) => {
    setOpen(false);
    onSelect(next);
  };
  // The brand's pages open from Tools instead of the top bar's brand menu or More.
  const inMore = view === "settings" || view === "channels";
  return (
    <>
      {present ? (
        <div
          inert={!open}
          className="tabbar-more"
          id="tabbar-more"
          ref={focusMenu}
        >
          <ViewLink
            view="channels"
            open={pick}
            className={inMore ? "active" : ""}
            aria-current={inMore ? "page" : undefined}
          >
            <Settings size={16} aria-hidden="true" />
            Settings
          </ViewLink>
          {manyCusos ? (
            <a href="/?cusos=1">
              <Users size={16} aria-hidden="true" />
              Your {AGENT_NAME}s
            </a>
          ) : null}
          <button
            type="button"
            className="tabbar-more-item"
            onClick={() => {
              setOpen(false);
              onConnectAgent();
            }}
          >
            <Plug size={16} aria-hidden="true" />
            Connect your own agent
          </button>
          <ThemeToggle className="tabbar-more-item" withLabel />
          {signOut ? (
            <form action={signOut}>
              <button type="submit" className="tabbar-more-item">
                <LogOut size={16} aria-hidden="true" />
                Sign out
              </button>
            </form>
          ) : null}
        </div>
      ) : null}
      <button
        ref={more}
        aria-label="Account"
        type="button"
        className={open || inMore ? "tab active" : "tab"}
        aria-expanded={open}
        aria-controls={open ? "tabbar-more" : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="tab-icon">
          <CircleUserRound size={20} aria-hidden="true" />
        </span>
      </button>
    </>
  );
}
