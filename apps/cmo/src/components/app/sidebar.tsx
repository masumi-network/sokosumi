"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import {
  CalendarDays,
  ChartLine,
  ChevronRight,
  Gift,
  House,
  type LucideIcon,
  Plug,
  Settings,
} from "lucide-react";
import { AGENT_NAME } from "../../lib/agent";
import { todayAttention } from "../../lib/today";
import type { View } from "../../lib/views";
import { AccountMenu } from "../account-menu";
import { CusoFace } from "../cuso";
import type { StartTopUp } from "../top-up";
import { BRAND_PAGES, BrandMenu } from "./brand-menu";
import { CusoStatus } from "./cuso-status";
import { SidebarCreditsRing } from "./sidebar-credits-ring";
import { ViewLink } from "./view-link";

type Page = readonly [View, string, LucideIcon];

/** Where the owner goes every day; the brand's pages sit behind its name, and the chat floats over every page. */
const MAIN = [
  ["today", "Today", House],
  ["calendar", "Calendar", CalendarDays],
  ["results", "Results", ChartLine],
] as const satisfies readonly Page[];

/** Every page; Settings opens from the account menu. */
export const VIEWS = [
  ...MAIN,
  ...BRAND_PAGES,
  ["settings", "Settings", Settings],
] as const satisfies readonly Page[];

/** First letter for the person avatar chip. */
export function initial(text: string): string {
  return text.trim().charAt(0).toUpperCase() || "?";
}

interface SidebarProps {
  overview: CmoOverview;
  view: View;
  onSelect: (view: View) => void;
  name: string;
  email: string;
  /** The account's picture; without one the avatar shows the initial. */
  image?: string | null;
  signOut?: () => Promise<void>;
  /** The person has another Cuso, so "Your Cusos" leads somewhere. */
  manyCusos?: boolean;
  /** Pins the time Cuso's "just filed" report counts from (previews, tests). */
  now?: Date;
  /** Opens the in-app referral share dialog. */
  onShare?: () => void;
  /** Opens the MCP "Connect Cuso to your own agent" modal dialog. */
  onConnectAgent?: () => void;
  /** Opens the Project credit top-up checkout when this Cuso may top up. */
  topUp?: StartTopUp | null;
}

/**
 * The app's sidebar: the Business (a menu of its pages) and the person on
 * top, the daily pages, and Cuso on his stage at the foot.
 */
export function Sidebar({
  overview,
  view,
  onSelect,
  name,
  email,
  image = null,
  signOut,
  manyCusos = false,
  now,
  onShare,
  onConnectAgent,
  topUp = null,
}: SidebarProps) {
  const needs = todayAttention(overview).count;
  const link = ([id, label]: Page) => (
    <ViewLink
      key={id}
      view={id}
      open={onSelect}
      className={view === id ? "active" : ""}
      aria-current={view === id ? "page" : undefined}
    >
      <span className="nav-label">{label}</span>
      {id === "today" && needs > 0 ? (
        <span className="count num" aria-label={`${needs} need you`}>
          {needs}
        </span>
      ) : null}
    </ViewLink>
  );
  return (
    <nav className="side" aria-label="Main">
      <header className="side-head">
        <BrandMenu overview={overview} view={view} onSelect={onSelect} />
        <AccountMenu
          label={`Account: ${name || email}`}
          signOut={signOut}
          cusoPicker={manyCusos}
          trigger={
            // The picked page's fill marks Settings as open.
            <span
              className={
                view === "settings"
                  ? "avatar-ring avatar-ring-active"
                  : "avatar-ring"
              }
              aria-hidden="true"
            >
              {image ? (
                <img
                  className="avatar avatar-photo"
                  src={image}
                  alt=""
                  width={36}
                  height={36}
                  referrerPolicy="no-referrer"
                />
              ) : (
                <span className="avatar avatar-initial">
                  {initial(name || email)}
                </span>
              )}
            </span>
          }
        >
          {(close) => (
            <>
              <p className="ob-who-person">
                <b>{name || email}</b>
                {name ? <span className="note">{email}</span> : null}
              </p>
              <ViewLink
                view="settings"
                open={(next) => {
                  close();
                  onSelect(next);
                }}
                className="ob-who-item"
                aria-current={view === "settings" ? "page" : undefined}
              >
                <Settings size={14} aria-hidden="true" />
                Settings
              </ViewLink>
            </>
          )}
        </AccountMenu>
      </header>
      <div className="nav">
        {/* The chat, set apart above the pages, opens as a page of its own. */}
        <ViewLink
          view="chat"
          open={onSelect}
          className="nav-chat"
          aria-current={view === "chat" ? "page" : undefined}
        >
          <CusoFace size={26} />
          <span className="nav-label">Chat with {AGENT_NAME}</span>
        </ViewLink>
        <div className="nav-main">{MAIN.map(link)}</div>
        <div className="side-ctas">
          {onConnectAgent ? (
            <button
              type="button"
              className="side-mcp-cta"
              onClick={onConnectAgent}
            >
              <span className="side-mcp-cta-body">
                <span className="side-mcp-cta-head">
                  <Plug size={14} aria-hidden="true" />
                  <span>Connect your own agent</span>
                </span>
                <span className="side-mcp-cta-sub">
                  Claude, Cursor, Codex &amp; MCP
                </span>
              </span>
              <ChevronRight
                size={14}
                className="side-mcp-cta-arrow"
                aria-hidden="true"
              />
            </button>
          ) : null}
          <div className="side-foot-row">
            {onShare ? (
              <button
                type="button"
                className="button button-small side-share"
                onClick={onShare}
              >
                <Gift size={14} aria-hidden="true" />
                <span>Share, get 1 month free</span>
              </button>
            ) : null}
            <SidebarCreditsRing
              billing={overview.billing}
              topUp={topUp}
              onOpenSettings={onSelect}
            />
          </div>
        </div>
      </div>
      <CusoStatus overview={overview} view={view} now={now} onOpen={onSelect} />
    </nav>
  );
}
