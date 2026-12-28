"use client";
import "./settings-layout.css";

import {
  Bell,
  CircleUserRound,
  CreditCard,
  Plug,
  Share2,
  SlidersHorizontal,
} from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { AGENT_NAME } from "../../lib/agent";
import { ViewLink } from "./view-link";

export const SETTINGS = [
  [
    "channels",
    "Channels",
    Share2,
    "Social accounts, posting permissions, approvals, ads, analytics and connections",
  ],
  [
    "cuso",
    AGENT_NAME,
    SlidersHorizontal,
    "Time zone, routines, schedule, video and presenter",
  ],
  [
    "integrations",
    "Integrations",
    Plug,
    "Connect your own agent, MCP, Claude, Cursor and Codex",
  ],
  [
    "billing",
    "Billing",
    CreditCard,
    "Plan, credits, subscription and payments",
  ],
  ["notifications", "Notifications", Bell, "Email requests and reminders"],
  [
    "account",
    "Account",
    CircleUserRound,
    "Profile, sign out, another website and start over",
  ],
] as const;
export type Section = (typeof SETTINGS)[number][0];

export function settingsSection(hash: string): Section {
  return (
    SETTINGS.find(([id]) => id !== "channels" && hash === "#" + id)?.[0] ??
    "billing"
  );
}

export function SettingsLayout({
  section,
  emailEnabled,
  onSelect,
  children,
}: {
  section: Section;
  emailEnabled: boolean;
  onSelect: (section: Section) => void;
  children: ReactNode;
}) {
  const visible = SETTINGS.filter(
    ([id]) => id !== "notifications" || emailEnabled,
  );
  return (
    <>
      <h1 className="page-title">Settings</h1>
      <div className="settings-split">
        <nav aria-label="Settings">
          {visible.map(([id, label, Icon]) => (
            <Fragment key={id}>
              {id === "channels" ||
              id === (emailEnabled ? "notifications" : "account") ? (
                <span className="note">
                  {id === "channels" ? "Workspace" : "Personal"}
                </span>
              ) : null}
              <ViewLink
                view={id === "channels" ? "channels" : "settings"}
                fragment={
                  id === "channels" || id === "billing" ? undefined : id
                }
                open={() => onSelect(id)}
                aria-current={section === id ? "page" : undefined}
              >
                <Icon size={16} aria-hidden="true" />
                {label}
              </ViewLink>
            </Fragment>
          ))}
        </nav>
        <div className="settings-detail">
          <h2>{visible.find(([id]) => section === id)?.[1]}</h2>
          {children}
        </div>
      </div>
    </>
  );
}
