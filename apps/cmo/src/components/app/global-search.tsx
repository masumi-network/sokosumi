"use client";

import type { CmoNewsletterState, CmoOverview } from "@sokosumi/core-client";
import {
  META_ADS_OFFERED,
  stripCmoInternalIds,
  withoutSokosumiLinks,
} from "@sokosumi/utils";
import {
  FileText,
  type LucideIcon,
  Mail,
  MessageCircle,
  Search,
  X,
} from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import { useLoaded } from "../../hooks/effects/use-loaded";
import { useModalDialog } from "../../hooks/effects/use-modal-dialog";
import { usePopupPresence } from "../../hooks/effects/use-popup-presence";
import { useScrollIntoViewWhen } from "../../hooks/effects/use-scroll-into-view-when";
import { AGENT_NAME } from "../../lib/agent";
import { brandProfile } from "../../lib/brand-sections";
import { channelLabel, connectedNetworks, pieceMade } from "../../lib/calendar";
import { commercialCalendarId } from "../../lib/commercials";
import {
  type NewsletterActions,
  newsletterBlocksToMarkdown,
} from "../../lib/newsletter";
import {
  dismissedChannelSet,
  isDismissedIdea,
  parkedEntryIds,
  upcomingEntryIds,
} from "../../lib/parked";
import type { ThreadItem } from "../../lib/thread";
import { mediaEntryIds } from "../../lib/today";
import type { View } from "../../lib/views";
import { ChannelIcon } from "../channel-icon";
import { SETTINGS, type Section } from "./settings-layout";
import { VIEWS } from "./sidebar";
import "./global-search.css";

const FILTERS = ["All", "Navigation", "Posts", "Settings", "Chat"] as const;
type Filter = (typeof FILTERS)[number];
interface Hit {
  title: string;
  body: string;
  view: View;
  target?: string;
  section?: Section;
  kind: Exclude<Filter, "All">;
  channel?: string;
  icon?: LucideIcon;
}
function words(...values: (string | string[] | undefined | null)[]) {
  return values.flat().filter(Boolean).join(" · ").replace(/\s+/g, " ");
}

function searchItems(
  o: CmoOverview,
  thread: ThreadItem[],
  origin: string,
  news: CmoNewsletterState | null,
) {
  const hits: Hit[] = [];
  const brain = o.brandBrain;
  const plan = o.strategy;
  const descriptions: Partial<Record<View, string>> = {
    today: o.businessName,
    brain: brain
      ? words(
          brain.summary,
          brain.products,
          brain.audience,
          brain.voice.tone,
          ...Object.values(brandProfile(brain)).map((s) =>
            words(
              s.headline,
              s.answer,
              s.findings?.map((f) => f.point),
            ),
          ),
        )
      : "",
    competitors: brain?.competitors
      .map((c) => words(c.name, c.note))
      .join(" · "),
    strategy: plan
      ? words(
          plan.summary,
          plan.why,
          plan.goals,
          plan.positioning,
          plan.audience,
          plan.idea?.sentence,
          plan.pillars.map((p) => p.name),
          plan.previews?.map((p) => words(p.title, p.body)),
        )
      : "",
    newsletter: news?.newsletter?.name,
    pictures: "Pictures, images and ads",
    ads: META_ADS_OFFERED
      ? "Google Search, Meta, campaigns and performance"
      : "Google Search, campaigns and performance",
    budget: "Monthly advertising spend",
  };
  for (const [view, title, icon] of VIEWS) {
    hits.push({
      kind: "Navigation",
      view,
      title,
      icon,
      body: descriptions[view] ?? "",
    });
  }
  hits.push({
    kind: "Navigation",
    view: "chat",
    title: "Chat with " + AGENT_NAME,
    body: "",
    icon: MessageCircle,
  });
  for (const [id, title, icon, description] of SETTINGS) {
    if (id === "notifications" && !o.emailAsks.available) continue;
    const details =
      id === "channels"
        ? o.channels.map((c) => words(c.provider, c.handle, c.displayName))
        : id === "cuso"
          ? [o.timeZone, ...o.routines.map((r) => r.name)]
          : [];
    hits.push({
      kind: "Settings",
      view: id === "channels" ? "channels" : "settings",
      section: id === "channels" ? undefined : id,
      title,
      icon,
      body: words("Settings", description, details),
    });
  }
  const beyond = new Set(o.production.beyondPlan);
  const parked = parkedEntryIds(o),
    upcoming = upcomingEntryIds(o),
    media = mediaEntryIds(o);
  const dismissed = dismissedChannelSet(o),
    connected = connectedNetworks(o.channels);
  for (const post of (o.approvedStrategy ?? o.strategy)?.calendar ?? []) {
    if (
      post.status === "skipped" ||
      beyond.has(post.id) ||
      isDismissedIdea(post, dismissed, connected)
    )
      continue;
    if (
      !pieceMade(post, media.has(post.id)) &&
      !parked.has(post.id) &&
      !upcoming.has(post.id)
    )
      continue;
    hits.push({
      kind: "Posts",
      view: "calendar",
      target: post.id,
      title: post.title,
      channel: post.channel,
      body: words(
        post.draft,
        post.firstComment,
        post.hook,
        post.brief,
        post.headline,
        post.slides,
        post.slideHeadlines,
        post.script,
        post.pillar,
        post.searchAd?.headlines,
        post.searchAd?.descriptions,
        post.format,
        post.status,
        post.date,
      ),
    });
  }
  for (const draft of o.drafts)
    hits.push({
      kind: "Posts",
      view: "calendar",
      target: "draft-" + draft.id,
      title: channelLabel(draft.provider) + " draft",
      body: draft.text,
      channel: draft.provider,
    });
  for (const ad of o.commercials ?? [])
    hits.push({
      kind: "Posts",
      view: "calendar",
      target: commercialCalendarId(ad.id),
      title: ad.title,
      body: words(ad.angle, ad.pillar, ad.scheduledDate),
    });
  if (news?.viewerCanManage && !news.isTestCopy) {
    for (const piece of news.draftPieces) {
      if (
        !hits.some(
          (hit) => hit.view === "calendar" && hit.target === piece.entryId,
        )
      )
        hits.push({
          kind: "Posts",
          view: "newsletter",
          target: "piece-" + piece.entryId,
          title: piece.title,
          body: piece.preview,
          channel: "newsletter",
        });
    }
  }
  for (const issue of news?.issues ?? [])
    hits.push({
      kind: "Posts",
      view: "newsletter",
      target: issue.id,
      icon: Mail,
      title: issue.subject,
      channel: "newsletter",
      body: words(issue.previewText, newsletterBlocksToMarkdown(issue.content)),
    });
  const plain = (s: string) =>
    stripCmoInternalIds(withoutSokosumiLinks(s, origin))
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\*\*/g, "");
  for (const item of thread) {
    const chat = { kind: "Chat", view: "chat", icon: MessageCircle } as const;
    if (item.kind === "message") {
      const m = item.message;
      hits.push({
        ...chat,
        target: "m-" + m.id,
        title: m.fromCuso ? AGENT_NAME : m.author || "You",
        body: plain(
          words(
            m.content,
            m.replies?.map((r) => r.content),
          ),
        ),
      });
    } else if (item.kind === "update") {
      const u = item.update;
      hits.push({
        ...chat,
        target: "u-" + u.id,
        title: plain(u.headline),
        body: plain(
          words(
            u.done,
            u.results,
            u.changes,
            u.learnings,
            u.posts.map((p) => p.text),
          ),
        ),
      });
    } else if (item.kind === "work") {
      hits.push({
        ...chat,
        target: "w-" + item.work.id,
        title: plain(item.work.title),
        body: plain(item.work.text ?? ""),
      });
    }
  }
  return hits;
}

function matches(items: Hit[], query: string, filter: Filter) {
  const q = query.trim().toLowerCase();
  const terms = q.split(/\s+/);
  return items
    .flatMap((hit) => {
      if (filter !== "All" && hit.kind !== filter) return [];
      const title = hit.title.toLowerCase(),
        body = hit.body.toLowerCase();
      const all = [title, body, hit.channel, hit.kind].join(" ").toLowerCase();
      if (!terms.every((t) => all.includes(t))) return [];
      const score = !q
        ? 0
        : title === q
          ? 10
          : title.startsWith(q)
            ? 9
            : title.includes(q)
              ? 8
              : body.includes(q)
                ? hit.kind === "Posts"
                  ? 7
                  : 6
                : 1;
      return [{ hit, score }];
    })
    .sort((a, b) => b.score - a.score)
    .map((r) => r.hit);
}

function excerpt(text: string, query: string) {
  const lower = text.toLowerCase(),
    q = query.trim().toLowerCase();
  const word = [q, ...q.split(/\s+/)].find((t) => t && lower.includes(t));
  if (!word) return text.slice(0, 120);
  const at = lower.indexOf(word);
  const start = at > 35 ? text.lastIndexOf(" ", at - 18) + 1 : 0,
    end = at + word.length;
  return (
    <>
      {start ? "…" : ""}
      {text.slice(start, at)}
      <mark>{text.slice(at, end)}</mark>
      {text.slice(end, end + 90)}
    </>
  );
}

interface SearchProps {
  overview: CmoOverview;
  thread: ThreadItem[];
  chatSearch?: "loading" | "ready" | "failed";
  webOrigin: string;
  newsletter?: NewsletterActions;
  onClose: () => void;
  onPick: (hit: Hit) => void;
}

export function GlobalSearch({
  open,
  ...props
}: SearchProps & { open: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useModalDialog(dialog, open, props.onClose);
  const present = usePopupPresence(open, dialog);
  if (!present) return null;
  return (
    <dialog
      className="global-search"
      aria-label={"Search " + props.overview.businessName}
      ref={dialog}
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <SearchContent {...props} />
    </dialog>
  );
}

function SearchContent({
  overview,
  thread,
  chatSearch,
  webOrigin,
  newsletter,
  onClose,
  onPick,
}: SearchProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("All");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const {
    value: news,
    loading,
    failed,
  } = useLoaded(newsletter?.loadNewsletter);
  const items = useMemo(
    () => searchItems(overview, thread, webOrigin, news),
    [overview, thread, webOrigin, news],
  );
  const hits = useMemo(
    () => matches(items, query, filter),
    [items, query, filter],
  );
  const active = Math.min(index, hits.length - 1);
  const selected = hits[active];
  const selectedId = id + "-" + active;
  useScrollIntoViewWhen(() => document.getElementById(selectedId), !!selected, {
    block: "nearest",
    resetKey: selectedId + filter + query,
  });
  return (
    <>
      <div className="global-search-field">
        <Search size={19} aria-hidden="true" />
        <input
          ref={input}
          role="combobox"
          aria-label="Search"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={id}
          aria-activedescendant={selected ? selectedId : undefined}
          placeholder={"Search " + overview.businessName + "…"}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setIndex(0);
          }}
          onKeyDown={(event) => {
            if (!selected || event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              onPick(selected);
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setIndex(
                (active + (event.key === "ArrowDown" ? 1 : -1) + hits.length) %
                  hits.length,
              );
            }
          }}
        />
        <button type="button" onClick={onClose} aria-label="Close search">
          <X size={18} />
        </button>
      </div>
      <div className="global-search-filters">
        {FILTERS.map((f) => (
          <button
            type="button"
            key={f}
            aria-pressed={filter === f}
            onClick={() => {
              setFilter(f);
              setIndex(0);
              input.current?.focus();
            }}
          >
            {f}
          </button>
        ))}
      </div>
      <div className="global-search-count note" role="status">
        {hits.length === 1 ? "1 result" : hits.length + " results"}
        {filter === "Chat" || filter === "All"
          ? chatSearch === "loading"
            ? " · Searching recent chat…"
            : chatSearch === "failed"
              ? " · Chat couldn’t refresh"
              : " · Up to 50 recent chat messages"
          : ""}
        {loading
          ? " · Loading newsletter…"
          : failed
            ? " · Newsletter unavailable"
            : ""}
      </div>
      <div
        id={id}
        role="listbox"
        aria-label="Search results"
        className="global-search-list"
      >
        {hits.map((hit, i) => {
          const Icon = hit.icon ?? FileText;
          return (
            <div
              key={[hit.view, hit.section, hit.target].join("/")}
              role="option"
              aria-selected={i === active}
              id={id + "-" + i}
              onClick={() => onPick(hit)}
              onMouseDown={(e) => e.preventDefault()}
            >
              {hit.channel ? (
                <ChannelIcon channel={hit.channel} size={19} />
              ) : (
                <Icon size={18} aria-hidden="true" />
              )}
              <div>
                <b>{excerpt(hit.title, query)}</b>
                {hit.body ? (
                  <span className="note">{excerpt(hit.body, query)}</span>
                ) : null}
              </div>
              <span className="note">
                {hit.channel ? channelLabel(hit.channel) : hit.kind}
              </span>
            </div>
          );
        })}
      </div>
      {hits.length === 0 &&
      !loading &&
      !(chatSearch === "loading" && (filter === "Chat" || filter === "All")) ? (
        <p className="global-search-empty">
          Try another word{filter !== "All" ? " or choose All" : ""}.
        </p>
      ) : null}
      <div className="global-search-keys note">
        <span>↑ ↓ Navigate</span>
        <span>↵ Open</span>
        <span>Esc Close</span>
      </div>
    </>
  );
}
