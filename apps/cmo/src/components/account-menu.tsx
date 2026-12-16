"use client";

import "./onboarding/onboarding.css";

import { ChevronDown, LogOut, Users } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { useEventListener } from "../hooks/effects/use-event-listener";
import { usePopupPresence } from "../hooks/effects/use-popup-presence";
import { AGENT_NAME } from "../lib/agent";
import { StartOver } from "./start-over";
import { ThemeToggle } from "./theme-toggle";

interface AccountMenuProps {
  label: string;
  startOver?: () => Promise<string | null>;
  /** With `startOver`: this Cuso has a subscription that starting over ends. */
  subscribed?: boolean;
  signOut?: (() => Promise<void>) | undefined;
  /** False where the Cuso picker has its own link (the app's sidebar). */
  cusoPicker?: boolean;
  /** The button's content in place of the label pill: the person's avatar. */
  trigger?: ReactNode;
  /** Items above the theme switch (the person, Settings) can now also follow it; `close` shuts the menu. */
  children?: (close: () => void, theme: ReactNode) => ReactNode;
}

/**
 * Who is signed in, the Cuso picker and the way out; closes on a click
 * outside or Escape.
 */
export function AccountMenu({
  label,
  startOver,
  subscribed = false,
  signOut,
  cusoPicker = true,
  trigger: person,
  children,
}: AccountMenuProps) {
  const theme = <ThemeToggle className="ob-who-item" withLabel />;
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const present = usePopupPresence(open, menu);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEventListener(open ? "document" : null, "mousedown", (event) => {
    if (root.current?.contains(event.target as Node)) return;
    setOpen(false);
  });
  useEventListener(open ? "document" : null, "keydown", (event) => {
    if (event.key !== "Escape") return;
    setOpen(false);
    trigger.current?.focus();
  });

  return (
    <div className="ob-who" ref={root}>
      <button
        ref={trigger}
        type="button"
        className={person ? "who-button" : "ob-who-button"}
        aria-expanded={open}
        aria-label={person ? label : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {person ?? (
          <>
            <span className="dot live" aria-hidden="true" />
            <span className="ob-who-name">{label}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </>
        )}
      </button>
      {present ? (
        <div className="ob-who-menu" ref={menu} inert={!open}>
          {children ? children(() => setOpen(false), theme) : theme}
          {cusoPicker ? (
            <a className="ob-who-item" href="/?cusos=1">
              <Users size={14} aria-hidden="true" />
              Your {AGENT_NAME}s
            </a>
          ) : null}
          {startOver ? (
            <StartOver
              className="ob-who-item"
              startOver={startOver}
              subscribed={subscribed}
            />
          ) : null}
          {signOut ? (
            <form action={signOut}>
              <button type="submit" className="ob-who-item">
                <LogOut size={14} aria-hidden="true" />
                Sign out
              </button>
            </form>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
