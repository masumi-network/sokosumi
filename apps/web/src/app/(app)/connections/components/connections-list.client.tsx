"use client";

import type { Connection, Connections } from "@sokosumi/core-client";
import {
  Bot,
  CalendarDays,
  ImagePlus,
  Landmark,
  Megaphone,
  MoreHorizontal,
  Plug,
  SearchCheck,
  Share2,
  Users,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { type ComponentType, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  type CalendarPrefs,
  parseCalendarPrefs,
  saveCalendarPrefs,
} from "@/app/calendar/calendar-prefs";
import {
  AGENT_TILE_GRID_CLASS,
  AgentTile,
} from "@/components/agents/directory/agent-tile";
import { AgentsSection } from "@/components/agents/directory/agents-page";
import { AGENTS_PAGE_CLASS } from "@/components/agents/directory/agents-page-classes";
import { PageEmpty } from "@/components/common/page-empty";
import { PageHeader } from "@/components/page-header";
import { PageSearchField } from "@/components/page-search-field";
import { BotFace, botFaceSeed } from "@/components/soko-bot/bot-face";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useConnectionReturn } from "@/hooks/effects/use-connection-return";
import {
  disconnectSokoBotIntegrationAction,
  listConnectionsAction,
} from "@/lib/actions/soko-bot/action";
import { startSokoBotConnect } from "@/lib/soko-bot/start-integration-connect";
import { cn } from "@/lib/utils";
import { CliCard } from "./cli-card.client";
import { McpCard } from "./mcp-card.client";
import { useProviderSearch } from "./use-provider-search.client";

const GROUP_SLUGS = [
  "calendar-mail",
  "social",
  "marketing-data",
  "communication",
  "crm-sales",
  "developer",
  "docs-storage",
  "productivity",
  "finance",
  "media-design",
  "people",
  "other",
] as const;
type BotRef = Connection["bots"][number];
type Account = Connection["accounts"][number];
const GROUP_CAP = 8;

const FEATURE_ICON: Record<string, ComponentType<{ className?: string }>> = {
  "soko-bot": Bot,
  calendar: CalendarDays,
  contacts: Users,
  fundraising: Landmark,
  social: Share2,
  "content-studio": ImagePlus,
  seo: SearchCheck,
  ads: Megaphone,
};

type Filter = "all" | "connected" | "available" | "team";

function readHidden(): CalendarPrefs {
  return parseCalendarPrefs(
    document.cookie
      .split("; ")
      .find((c) => c.startsWith("sokosumi.calendar="))
      ?.split("=")[1],
  );
}

export function ConnectionsList({ initial }: { initial: Connections | null }) {
  const t = useTranslations("App.Connections.List");
  const tError = useTranslations("App.Error");
  const tSearch = useTranslations("App.PageSearch");
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [data, setData] = useState(initial);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useProviderSearch(
    params.get("provider"),
    data?.connections ?? [],
    () => setFilter("all"),
  );
  const [open, setOpen] = useState<Connection | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [highlight, setHighlight] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [hidden, setHidden] = useState<string[] | null>(null);
  const [, startTransition] = useTransition();

  async function reload() {
    const result = await listConnectionsAction({});
    if (result.ok) setData(result.value);
    return result.ok ? result.value : null;
  }

  // Back from the provider: refresh in place, highlight the row, drop the param.
  useConnectionReturn(params.get("connected"), (provider) => {
    setHighlight(provider);
    void reload().then((fresh) => {
      const row = fresh?.connections.find((c) => c.provider === provider);
      if (!fresh) toast.error(t("loadError"));
      else if (row?.status === "connected") toast.success(t("connected"));
      else toast.error(t("notConnected", { name: row?.name ?? provider }));
      document
        .getElementById(`connection-${provider}`)
        ?.scrollIntoView({ block: "center" });
    });
    router.replace(pathname, { scroll: false });
  });

  function connect(c: Connection) {
    if (c.source !== "composio") {
      router.push(c.manageHref ?? pathname);
      return;
    }
    setBusy(c.provider);
    startTransition(async () => {
      const error = await startSokoBotConnect(c.provider, {
        returnTo: `/connections?connected=${encodeURIComponent(c.provider)}`,
      });
      if (error) {
        setBusy(null);
        toast.error(error.message ?? t("connectError"));
      }
    });
  }

  function disconnect(c: Connection) {
    setBusy(c.provider);
    startTransition(async () => {
      const result = await disconnectSokoBotIntegrationAction({
        provider: c.provider,
      });
      setBusy(null);
      if (!result.ok) {
        toast.error(result.error.message ?? t("disconnectError"));
        return;
      }
      setOpen(null);
      setConfirming(false);
      toast.success(t("disconnected", { name: c.name }));
      await reload();
    });
  }

  function openDetail(c: Connection) {
    setHidden(readHidden().hidden);
    setConfirming(false);
    setOpen(c);
  }

  function showInCalendar(c: Connection, show: boolean) {
    if (!c.connectionId) return;
    const prefs = readHidden();
    const next = show
      ? prefs.hidden.filter((id) => id !== c.connectionId)
      : [...new Set([...prefs.hidden, c.connectionId])];
    saveCalendarPrefs({ ...prefs, hidden: next });
    setHidden(next);
  }

  const q = query.trim().toLowerCase();
  const hasTeam = data?.connections.some((c) => c.owner === "team") ?? false;
  const filtering = Boolean(q) || filter !== "all";
  const visible = (data?.connections ?? [])
    .filter((c) => (filter === "team" ? c.owner === "team" : c.owner === "you"))
    .filter(
      (c) =>
        c.name.toLowerCase().includes(q) &&
        (filter === "all" ||
          filter === "team" ||
          (filter === "connected") === (c.status !== "not_connected")),
    )
    .sort(
      (a, b) =>
        Number(a.status === "not_connected") -
        Number(b.status === "not_connected"),
    );

  // Calendar & mail, Social, Marketing & data first, then Composio's own
  // categories, the biggest first.
  const byGroup = new Map<string, { name: string; rows: Connection[] }>();
  for (const c of visible) {
    const group = byGroup.get(c.category) ?? { name: c.categoryName, rows: [] };
    group.rows.push(c);
    byGroup.set(c.category, group);
  }
  // The three first, "More tools" last, the rest in a fixed order.
  const groups = [...byGroup.entries()].sort(
    ([a], [b]) =>
      GROUP_SLUGS.indexOf(a as never) - GROUP_SLUGS.indexOf(b as never),
  );

  return (
    <>
      <PageHeader
        title={t("title")}
        search={
          data ? (
            <PageSearchField
              inHeader
              value={query}
              maxLength={100}
              onValueChange={setQuery}
              placeholder={t("search")}
            />
          ) : null
        }
        tabs={
          data ? (
            <ToggleGroup
              type="single"
              aria-label={t("filter")}
              value={filter}
              onValueChange={(v) => v && setFilter(v as Filter)}
            >
              {(["all", "connected", "available"] as const).map((f) => (
                <ToggleGroupItem key={f} value={f} className="flex-none">
                  {t(`filters.${f}`)}
                </ToggleGroupItem>
              ))}
              {hasTeam && (
                <ToggleGroupItem value="team" className="flex-none">
                  {t("filters.team")}
                </ToggleGroupItem>
              )}
            </ToggleGroup>
          ) : null
        }
      />
      <div className={AGENTS_PAGE_CLASS}>
        <AgentsSection
          id="connections-services-title"
          title={t("serviceTitle")}
          note={t("serviceNote")}
        >
          {!data && (
            <PageEmpty
              kind="error"
              title={t("loadError")}
              description={tError("description")}
              action={
                <Button variant="outline" onClick={() => void reload()}>
                  {t("retry")}
                </Button>
              }
            />
          )}
          {data && !visible.length && (
            <PageEmpty
              kind="none"
              title={t("empty")}
              description={
                q
                  ? tSearch("noMatchesDescription", { query: query.trim() })
                  : t("serviceNote")
              }
              action={
                filtering ? (
                  <Button
                    variant="outline"
                    onClick={() => {
                      setQuery("");
                      setFilter("all");
                    }}
                  >
                    {q ? tSearch("clear") : t("filters.all")}
                  </Button>
                ) : undefined
              }
            />
          )}
          {data &&
            groups.map(([slug, group]) => {
              const all = group.rows;
              // A long group shows its connected cards and a few more until asked.
              const rows =
                filtering || expanded.has(slug)
                  ? all
                  : all.filter(
                      (c, i) => c.status !== "not_connected" || i < GROUP_CAP,
                    );
              if (!rows.length) return null;
              return (
                <div key={slug} className="flex flex-col gap-2">
                  <h3 className="text-muted-foreground pt-1 text-xs font-medium">
                    {(GROUP_SLUGS as readonly string[]).includes(slug)
                      ? t(`groups.${slug as (typeof GROUP_SLUGS)[number]}`)
                      : group.name}
                  </h3>
                  <ul className={AGENT_TILE_GRID_CLASS}>
                    {rows.map((c) => (
                      <li
                        key={`${c.provider}-${c.connectionId ?? "none"}-${c.owner}-${c.ownerName ?? ""}`}
                        id={`connection-${c.provider}`}
                        className={cn(
                          "rounded-lg",
                          highlight === c.provider && "ring-ring ring-2",
                        )}
                      >
                        <ConnectionTile
                          c={c}
                          busy={busy === c.provider}
                          onOpen={() => openDetail(c)}
                          onConnect={() => connect(c)}
                        />
                      </li>
                    ))}
                  </ul>
                  {rows.length < all.length && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="self-start"
                      onClick={() => setExpanded(new Set(expanded).add(slug))}
                    >
                      {t("showMore", { count: all.length - rows.length })}
                    </Button>
                  )}
                </div>
              );
            })}
        </AgentsSection>

        <AgentsSection
          id="connections-agent-title"
          title={t("agentTitle")}
          note={t("agentNote")}
        >
          <ul className={AGENT_TILE_GRID_CLASS}>
            <li>
              <McpCard />
            </li>
            <li>
              <CliCard />
            </li>
          </ul>
        </AgentsSection>
      </div>

      <Sheet
        open={!!open}
        onOpenChange={(o) => {
          if (!o) {
            setOpen(null);
            setConfirming(false);
          }
        }}
      >
        {open && (
          <Detail
            c={open}
            confirming={confirming}
            busy={busy === open.provider}
            showCalendar={
              !!open.connectionId && !(hidden ?? []).includes(open.connectionId)
            }
            onShowCalendar={(show) => showInCalendar(open, show)}
            onConfirm={setConfirming}
            onDisconnect={() => disconnect(open)}
          />
        )}
      </Sheet>
    </>
  );
}

function ConnectionTile({
  c,
  busy,
  onOpen,
  onConnect,
}: {
  c: Connection;
  busy: boolean;
  onOpen: () => void;
  onConnect: () => void;
}) {
  const t = useTranslations("App.Connections.List");
  const team = c.owner === "team";
  const connected = c.status === "connected" || team;
  const reconnect = c.status === "needs_reconnect" && !team;
  const names = c.usedBy.map((u) => t(`uses.${u.feature}`));
  const uses =
    names.slice(0, 2).join(" · ") +
    (names.length > 2 ? ` · +${names.length - 2}` : "");
  const first = c.accounts[0];
  const more = c.accounts.length - 1;
  // Connected cards always show the account; a connection with several shows
  // the first and how many more.
  const accountLine =
    (connected || reconnect) && !team && first ? (
      <span className="flex min-w-0 items-center gap-1.5">
        {first.label ? (
          <AccountFace account={first} className="size-4" />
        ) : null}
        <span className="truncate">
          {first.label ?? t("accountHidden")}
          {more > 0 ? ` · ${t("moreAccounts", { count: more })}` : ""}
        </span>
      </span>
    ) : null;
  return (
    <AgentTile
      onOpen={onOpen}
      avatar={
        c.logoUrl ? (
          // Dark: a light plate, the recipe of the Soko Bot connectors, so a
          // black mark on a transparent logo stays visible on the dark card.
          // biome-ignore lint/performance/noImgElement: small remote provider logo
          <img
            src={c.logoUrl}
            alt=""
            className="dark:bg-foreground size-10 rounded-lg object-contain dark:rounded-md dark:p-1"
          />
        ) : (
          <Plug aria-hidden className="text-muted-foreground size-6" />
        )
      }
      name={c.name}
      purpose={c.description}
      extra={accountLine ?? (c.via === "soko-bot" ? t("viaSokoBot") : null)}
      status={
        reconnect || (team && c.status !== "connected") ? (
          <Badge variant="destructive">{t("status.needs_reconnect")}</Badge>
        ) : connected ? (
          <Badge variant="muted">{t("status.connected")}</Badge>
        ) : null
      }
      meta={
        team ? (
          <span className="truncate">
            {t("connectedBy", { name: c.ownerName ?? t("teammate") })}
          </span>
        ) : connected && c.bots.length > 0 ? (
          <BotsLine bots={c.bots} />
        ) : (
          <span className="truncate">{uses}</span>
        )
      }
      action={
        connected && !reconnect ? (
          <Button
            size="icon"
            className="size-10 md:size-8"
            onClick={onOpen}
            aria-label={`${t("actions.manage")} ${c.name}`}
          >
            <MoreHorizontal aria-hidden className="size-4" />
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={busy}
            onClick={onConnect}
            aria-label={`${t(`actions.${reconnect ? "reconnect" : "connect"}`)} ${c.name}`}
          >
            {t(`actions.${reconnect ? "reconnect" : "connect"}`)}
          </Button>
        )
      }
    />
  );
}

function Detail({
  c,
  confirming,
  busy,
  showCalendar,
  onShowCalendar,
  onConfirm,
  onDisconnect,
}: {
  c: Connection;
  confirming: boolean;
  busy: boolean;
  showCalendar: boolean;
  onShowCalendar: (show: boolean) => void;
  onConfirm: (confirming: boolean) => void;
  onDisconnect: () => void;
}) {
  const t = useTranslations("App.Connections.List");
  const format = useFormatter();
  const connected = c.status !== "not_connected";
  const canDisconnect =
    c.source === "composio" && c.owner === "you" && connected;
  return (
    <SheetContent
      side="right"
      className="w-full gap-0 overflow-y-auto sm:max-w-md"
      aria-describedby={undefined}
      onOpenAutoFocus={(e) => e.preventDefault()}
    >
      <SheetHeader>
        <SheetTitle>{c.name}</SheetTitle>
        <SheetDescription>
          {confirming
            ? t("confirm", {
                name: c.name,
                uses: c.usedBy.map((u) => t(`uses.${u.feature}`)).join(", "),
              })
            : c.description}
        </SheetDescription>
      </SheetHeader>
      {!confirming && (
        <div className="space-y-5 px-4 pb-4">
          {connected && (
            <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1.5 text-sm">
              <dt className="text-muted-foreground">{t("owner")}</dt>
              <dd>
                {c.owner === "team"
                  ? (c.ownerName ?? t("teammate"))
                  : t("ownerYou")}
              </dd>
              {c.connectedAt && (
                <>
                  <dt className="text-muted-foreground">{t("connectedOn")}</dt>
                  <dd>
                    {format.dateTime(new Date(c.connectedAt), {
                      dateStyle: "medium",
                    })}
                  </dd>
                </>
              )}
            </dl>
          )}
          {connected && c.accounts.length > 0 && (
            <div>
              <h3 className="text-muted-foreground mb-1 text-xs font-medium">
                {t("accounts", { count: c.accounts.length })}
              </h3>
              <ul>
                {c.accounts.map((a) => (
                  <li
                    key={a.id}
                    className="border-border flex flex-col gap-2 border-b py-2 text-sm"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {a.label ? (
                        <AccountFace account={a} className="size-6" />
                      ) : null}
                      <span
                        className={cn(
                          "truncate",
                          a.label ? "font-medium" : "text-muted-foreground",
                        )}
                      >
                        {a.label ?? t("accountHidden")}
                      </span>
                    </span>
                    {a.projects.length > 0 && (
                      <span className="flex flex-wrap gap-1">
                        {a.projects.map((p) => (
                          <Badge key={p} variant="outline">
                            {p}
                          </Badge>
                        ))}
                      </span>
                    )}
                    {a.bots.length > 0 && <BotsLine bots={a.bots} all />}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {connected && c.bots.length > 0 && (
            <div>
              <h3 className="text-muted-foreground mb-1 text-xs font-medium">
                {t("sokoBots")}
              </h3>
              <ul>
                {c.bots.map((b) => (
                  <li
                    key={b.id}
                    className="border-border flex items-center gap-2 border-b py-2 text-sm"
                  >
                    <BotAvatar bot={b} className="size-6" />
                    <span className="truncate">
                      {b.name ?? t("sokoBotFallback")}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <h3 className="text-muted-foreground mb-1 text-xs font-medium">
              {t("usedIn")}
            </h3>
            <ul>
              {c.usedBy.map((u) => {
                const Icon = FEATURE_ICON[u.feature] ?? Plug;
                const calendarSwitch =
                  u.feature === "calendar" &&
                  c.source === "composio" &&
                  connected &&
                  c.owner === "you" &&
                  !!c.connectionId;
                return (
                  <li
                    key={u.feature}
                    className="border-border flex min-h-12 items-center gap-3 border-b py-2 text-sm"
                  >
                    <Icon
                      aria-hidden
                      className="text-muted-foreground size-4 shrink-0"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">
                        {t(`uses.${u.feature}`)}
                      </span>
                      <span className="text-muted-foreground block text-xs">
                        {t(`useLines.${u.feature}`)}
                      </span>
                    </span>
                    {calendarSwitch ? (
                      <Switch
                        checked={showCalendar}
                        onCheckedChange={onShowCalendar}
                        aria-label={t("showInCalendar")}
                      />
                    ) : (
                      <Button asChild variant="link" size="sm">
                        <Link href={u.href}>{t("open")}</Link>
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
      <div className="mt-auto flex items-center justify-end gap-2 p-4">
        {confirming ? (
          <>
            <Button variant="ghost" onClick={() => onConfirm(false)}>
              {t("cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={onDisconnect}
            >
              {t("disconnect")}
            </Button>
          </>
        ) : canDisconnect ? (
          <Button variant="outline" onClick={() => onConfirm(true)}>
            {t("disconnect")}
          </Button>
        ) : (
          c.manageHref && (
            <Button asChild variant="outline">
              <Link href={c.manageHref}>{t("manageElsewhere")}</Link>
            </Button>
          )
        )}
      </div>
    </SheetContent>
  );
}

function BotAvatar({ bot, className }: { bot: BotRef; className?: string }) {
  return (
    <BotFace
      imageUrl={bot.avatarImageUrl}
      seed={botFaceSeed({ id: bot.id, avatarSeed: bot.avatarSeed })}
      className={cn("shrink-0", className)}
    />
  );
}

/** Round faces, the first names and how many more. */
function BotsLine({ bots, all = false }: { bots: BotRef[]; all?: boolean }) {
  const t = useTranslations("App.Connections.List");
  const shown = all ? bots : bots.slice(0, 2);
  const rest = bots.length - shown.length;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="flex shrink-0 -space-x-1.5">
        {shown.map((b) => (
          <BotAvatar
            key={b.id}
            bot={b}
            className="ring-background size-4 rounded-full ring-2"
          />
        ))}
      </span>
      <span className="truncate">
        {shown.map((b) => b.name ?? t("sokoBotFallback")).join(", ")}
        {rest > 0 ? ` +${rest}` : ""}
      </span>
    </span>
  );
}

function AccountFace({
  account,
  className,
}: {
  account: Account;
  className?: string;
}) {
  return (
    <Avatar className={cn("shrink-0", className)}>
      {account.avatarUrl ? (
        <AvatarImage src={account.avatarUrl} alt="" />
      ) : null}
      <AvatarFallback className="bg-muted text-muted-foreground text-2xs">
        {(account.label ?? "?").replace(/^@/, "").slice(0, 1).toUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}
