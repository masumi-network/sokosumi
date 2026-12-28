"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import {
  CalendarDays,
  ChartLine,
  ChevronUp,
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
import { BRAND_PAGES, BrandIdentity, ToolsMenu } from "./brand-menu";
import { ChatCount } from "./chat-count";
import { CusoStatus } from "./cuso-status";
import { SidebarCreditsRing } from "./sidebar-credits-ring";
import { ViewLink } from "./view-link";

type Page = readonly [View, string, LucideIcon];

/** Where the owner goes every day; the brand's pages sit beside them in Tools, and the chat floats over every page. */
export const MAIN = [
  ["today", "Today", House],
  ["calendar", "Calendar", CalendarDays],
  ["results", "Results", ChartLine],
] as const satisfies readonly Page[];

/** Every page outside Settings; Settings opens from the account menu. */
export const VIEWS = [
  ...MAIN,
  ...BRAND_PAGES,
] as const satisfies readonly Page[];

/** First letter for the person avatar chip. */
export function initial(text: string): string {
  return text.trim().charAt(0).toUpperCase() || "?";
}

interface SidebarProps {
  unread?: number;
  overview: CmoOverview;
  view: View;
  onSelect: (view: View) => void;
  onSearch: () => void;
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
 * top, the daily pages, and Cuso on his stage at the foot. The new layout
 * puts the person above the stage and separates the tools from the Business.
 */
export function Sidebar({
  unread = 0,
  overview,
  view,
  onSelect,
  onSearch,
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
        <BrandIdentity overview={overview} onSearch={onSearch} />
      </header>
      <div className="nav">
        {/* The chat, set apart above the pages, opens as a page of its own. */}
        <ViewLink
          view="chat"
          open={onSelect}
          className={view === "chat" ? "nav-chat active" : "nav-chat"}
          aria-current={view === "chat" ? "page" : undefined}
        >
          <span className="nav-chat-bubble">
            <CusoFace size={36} />
          </span>
          <span className="nav-label">
            <span>Chat with {AGENT_NAME}</span>
            <small>Ask, change, approve</small>
          </span>
          <ChatCount count={unread} />
        </ViewLink>
        <div className="nav-main">
          {MAIN.map(link)}
          <ToolsMenu view={view} onSelect={onSelect} />
        </div>
        <div className="side-ctas">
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
      <AccountMenu
        label={`Account: ${name || email}`}
        signOut={signOut}
        cusoPicker={manyCusos}
        trigger={
          <>
            {/* The picked page's fill marks Settings as open. */}
            <span
              className={
                view === "settings" || view === "channels"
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
            <span className="account-name">
              <b>{name || email}</b>
              <span>Account &amp; settings</span>
            </span>
            <ChevronUp size={16} aria-hidden="true" />
          </>
        }
      >
        {(close, theme) => (
          <>
            <p className="ob-who-person">
              <span className="note">{email}</span>
            </p>
            {onConnectAgent ? (
              <button
                className="ob-who-item"
                type="button"
                onClick={() => {
                  close();
                  onConnectAgent();
                }}
              >
                <Plug size={14} aria-hidden="true" />
                Connect your own agent
              </button>
            ) : null}
            {theme}
            <ViewLink
              view="channels"
              open={(next) => {
                close();
                onSelect(next);
              }}
              className="ob-who-item"
              aria-current={
                view === "settings" || view === "channels" ? "page" : undefined
              }
            >
              <Settings size={14} aria-hidden="true" />
              Settings
            </ViewLink>
          </>
        )}
      </AccountMenu>
      <CusoStatus overview={overview} view={view} now={now} onOpen={onSelect} />
    </nav>
  );
}
