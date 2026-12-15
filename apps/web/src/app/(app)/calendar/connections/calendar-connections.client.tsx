"use client";

import {
  type CalendarConnection,
  patchWorkspacesCalendarConnectionsById,
  postWorkspacesCalendarConnectionsByIdRefresh,
} from "@sokosumi/core-client";
import { ArrowLeft, CalendarDays, Ellipsis, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import {
  type CalendarPrefs,
  saveCalendarPrefs,
} from "@/app/calendar/calendar-prefs";
import { ConfirmRemove } from "@/app/company/components/confirm-remove";
import { SOKO_BOT_PROVIDER_LOGOS } from "@/components/soko-bot/provider-logos";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useScheduledTimeoutMap } from "@/hooks/effects/use-scheduled-timeout";
import { useTimeout } from "@/hooks/effects/use-timeout";
import { disconnectSokoBotIntegrationAction } from "@/lib/actions/soko-bot/action";
import { getBrowserCoreClient } from "@/lib/clients/core.browser.client";
import { startSokoBotConnect } from "@/lib/soko-bot/start-integration-connect";

const VISIBILITIES = ["PRIVATE", "BUSY", "SHARED"] as const;
const PROVIDERS = ["googlecalendar", "outlook"] as const;

function ProviderLogo({ provider }: { provider: string }) {
  if (provider === "sokosumi")
    return (
      <CalendarDays
        aria-hidden
        className="text-muted-foreground size-8 shrink-0 p-1.5"
      />
    );
  const Logo = SOKO_BOT_PROVIDER_LOGOS[provider];
  return Logo ? (
    <Logo className="size-8 shrink-0" />
  ) : (
    <img
      alt=""
      className="size-8 shrink-0 rounded-md object-contain"
      src={`https://logos.composio.dev/api/${provider}`}
    />
  );
}

/**
 * The viewer's calendars, Apple's settings way: one row each with its
 * account, who sees it, a switch for the Calendar and a menu; then the
 * providers still to connect.
 */
export function CalendarConnections({
  connections: initial,
  prefs,
}: {
  connections: CalendarConnection[];
  prefs: CalendarPrefs;
}) {
  const t = useTranslations("App.Calendar");
  const format = useFormatter();
  const router = useRouter();
  const [connections, setConnections] = useState(initial);
  const [hidden, setHidden] = useState(prefs.hidden);
  const [busy, setBusy] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<CalendarConnection | null>(null);
  /** When Core takes each connection's next press, as it last said. */
  const [availableAt, setAvailableAt] = useState<Record<string, number>>(() =>
    Object.fromEntries(
      initial.flatMap((row) =>
        row.sync?.refreshAvailableAt
          ? [[row.id, new Date(row.sync.refreshAvailableAt).getTime()]]
          : [],
      ),
    ),
  );
  /** Connections whose Refresh waits out the press limit, from the first paint. */
  const [cooling, setCooling] = useState<string[]>(() =>
    Object.entries(availableAt)
      .filter(([, until]) => until > Date.now())
      .map(([id]) => id),
  );
  const coolingTimers = useScheduledTimeoutMap();
  // Re-enable the presses the page loaded inside the limit when Core takes them.
  useTimeout(() => {
    for (const row of initial) {
      const until = availableAt[row.id];
      if (until !== undefined && until > Date.now()) coolDown(row, until);
    }
  }, "immediate");
  const connected = new Set(connections.map((row) => row.provider));
  const sokosumi = (row: CalendarConnection) => row.provider === "sokosumi";

  async function setVisibility(
    connection: CalendarConnection,
    visibility: CalendarConnection["calendarVisibility"],
  ) {
    const before = connections;
    setConnections((rows) =>
      rows.map((row) =>
        row.id === connection.id
          ? { ...row, calendarVisibility: visibility }
          : row,
      ),
    );
    try {
      await patchWorkspacesCalendarConnectionsById({
        client: getBrowserCoreClient(),
        throwOnError: true,
        path: { id: connection.id },
        body: { calendarVisibility: visibility },
      });
      toast.success(
        t("visibility.saved", { visibility: t(`visibility.${visibility}`) }),
      );
      router.refresh();
    } catch {
      setConnections(before);
      toast.error(t("visibility.failed"));
    }
  }

  /** Holds the Refresh button until Core takes another press. */
  function coolDown(connection: CalendarConnection, until: number) {
    setAvailableAt((times) => ({ ...times, [connection.id]: until }));
    setCooling((ids) =>
      ids.includes(connection.id) ? ids : [...ids, connection.id],
    );
    coolingTimers.schedule(
      connection.id,
      () => setCooling((ids) => ids.filter((id) => id !== connection.id)),
      Math.max(0, until - Date.now()),
    );
  }

  async function refresh(connection: CalendarConnection) {
    // A press Core would refuse is not sent: the page may predate it.
    const waitMs = (availableAt[connection.id] ?? 0) - Date.now();
    if (waitMs > 0) {
      toast.info(
        t("connections.refreshWait", { seconds: Math.ceil(waitMs / 1000) }),
      );
      coolDown(connection, availableAt[connection.id] ?? 0);
      return;
    }
    setBusy(connection.id);
    const { data, error, response } =
      await postWorkspacesCalendarConnectionsByIdRefresh({
        client: getBrowserCoreClient(),
        path: { id: connection.id },
      });
    setBusy(null);
    if (data) {
      setConnections((rows) =>
        rows.map((row) =>
          row.id === connection.id ? { ...row, sync: data.data } : row,
        ),
      );
      toast.success(t("connections.refreshing"));
      coolDown(
        connection,
        data.data?.refreshAvailableAt
          ? new Date(data.data.refreshAvailableAt).getTime()
          : Date.now() + 60_000,
      );
      return;
    }
    if (response?.status === 429) {
      const seconds =
        (error as { retryAfterSeconds?: number } | undefined)
          ?.retryAfterSeconds ?? 60;
      toast.info(t("connections.refreshWait", { seconds }));
      coolDown(connection, Date.now() + seconds * 1000);
      return;
    }
    toast.error(t("connections.refreshFailed"));
  }

  function showInCalendar(connection: CalendarConnection, on: boolean) {
    const next = on
      ? hidden.filter((id) => id !== connection.id)
      : [...hidden, connection.id];
    setHidden(next);
    saveCalendarPrefs({ ...prefs, hidden: next });
  }

  async function connect(provider: string) {
    setBusy(provider);
    const error = await startSokoBotConnect(provider, {
      returnTo: "/calendar/connections",
    });
    if (error) {
      setBusy(null);
      toast.error(error.message ?? t("connections.connectFailed"));
    }
  }

  async function disconnect(connection: CalendarConnection) {
    setBusy(connection.id);
    const result = await disconnectSokoBotIntegrationAction({
      provider: connection.provider,
    });
    setBusy(null);
    setLeaving(null);
    if (!result.ok) {
      toast.error(result.error.message ?? t("connections.disconnectFailed"));
      return;
    }
    setConnections((rows) => rows.filter((row) => row.id !== connection.id));
    toast.success(t("connections.disconnected", { name: connection.name }));
    router.refresh();
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-8 py-6">
      <header>
        {/* The sidebar has no row for this page: this link says where it sits. */}
        <Link
          className="text-muted-foreground hover:text-foreground mb-2 inline-flex min-h-8 items-center gap-1.5 text-sm"
          href="/calendar"
        >
          <ArrowLeft aria-hidden className="size-4" />
          {t("connections.back")}
        </Link>
        <h1 className="text-lg font-semibold">{t("connections.title")}</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          {t("connections.description")}
        </p>
      </header>

      <section
        className="flex flex-col gap-3"
        data-testid="calendar-connections"
      >
        {connections.every(sokosumi) ? (
          <p className="text-muted-foreground text-sm">
            {t("connections.none")}
          </p>
        ) : null}
        {connections.map((connection) => (
          <article
            className="bg-card border-border flex flex-col gap-4 rounded-2xl border p-4"
            data-testid="calendar-connection"
            key={connection.id}
          >
            <div className="flex items-center gap-3">
              <ProviderLogo provider={connection.provider} />
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-sm font-medium">
                  {connection.name}
                </h2>
                <p className="text-muted-foreground truncate text-xs">
                  {sokosumi(connection)
                    ? t("connections.ownNote")
                    : connection.status === "CONNECTED"
                      ? t("connections.connected")
                      : t("connections.needsReconnect")}
                  {connection.connectedAt
                    ? ` · ${format.dateTime(connection.connectedAt, { month: "short", day: "numeric", year: "numeric" })}`
                    : ""}
                  {sokosumi(connection) ? "" : ` · ${t("connections.usedBy")}`}
                </p>
                {connection.sync ? (
                  <p
                    className="text-muted-foreground truncate text-xs"
                    data-testid="calendar-last-synced"
                  >
                    {connection.sync.syncedAt
                      ? t("connections.lastSynced", {
                          when: format.relativeTime(
                            connection.sync.syncedAt,
                            new Date(),
                          ),
                        })
                      : connection.sync.state === "unreadable"
                        ? t("connections.syncFailed")
                        : t("connections.firstSync")}
                    {connection.sync.syncedAt &&
                    connection.sync.state === "unreadable"
                      ? ` · ${t("connections.syncFailed")}`
                      : ""}
                  </p>
                ) : null}
              </div>
              {connection.sync ? (
                <Button
                  aria-label={t("connections.refresh")}
                  disabled={cooling.includes(connection.id)}
                  loading={busy === connection.id}
                  onClick={() => void refresh(connection)}
                  size="icon"
                  title={t("connections.refresh")}
                  variant="ghost"
                >
                  <RefreshCw aria-hidden className="size-4" />
                </Button>
              ) : null}
              {connection.status === "NEEDS_RECONNECT" ? (
                <Button
                  loading={busy === connection.provider}
                  onClick={() => void connect(connection.provider)}
                  size="sm"
                  variant="default"
                >
                  {t("connections.reconnect")}
                </Button>
              ) : null}
              {sokosumi(connection) ? null : (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      aria-label={t("detail.more")}
                      size="icon"
                      variant="ghost"
                    >
                      <Ellipsis aria-hidden className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onSelect={() => setLeaving(connection)}
                      variant="destructive"
                    >
                      {t("connections.disconnect")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
            <label className="flex items-center justify-between gap-3 text-sm">
              {t("connections.showInCalendar")}
              <Switch
                checked={!hidden.includes(connection.id)}
                onCheckedChange={(on) => showInCalendar(connection, on)}
              />
            </label>
            {sokosumi(connection) ? null : (
              <div className="flex flex-col gap-1.5">
                <span className="text-muted-foreground text-xs">
                  {t("visibility.title")}
                </span>
                <ToggleGroup
                  aria-label={t("visibility.title")}
                  className="w-full"
                  onValueChange={(value) => {
                    const next = VISIBILITIES.find((item) => item === value);
                    if (next) void setVisibility(connection, next);
                  }}
                  type="single"
                  value={connection.calendarVisibility}
                >
                  {VISIBILITIES.map((value) => (
                    <ToggleGroupItem
                      className="flex-1"
                      key={value}
                      value={value}
                    >
                      {t(`visibility.${value}`)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                <span className="text-muted-foreground text-xs">
                  {t(`visibility.${connection.calendarVisibility}_hint`)}
                </span>
              </div>
            )}
          </article>
        ))}
      </section>

      {PROVIDERS.some((provider) => !connected.has(provider)) ? (
        <section className="flex flex-col">
          <h2 className="text-muted-foreground pb-1 text-xs font-medium">
            {t("connections.connectTitle")}
          </h2>
          {PROVIDERS.filter((provider) => !connected.has(provider)).map(
            (provider) => (
              <button
                className="hover:bg-quinary flex min-h-14 items-center gap-3 rounded-xl px-2 text-start text-sm"
                data-testid="calendar-connect"
                disabled={busy === provider}
                key={provider}
                onClick={() => void connect(provider)}
                type="button"
              >
                <ProviderLogo provider={provider} />
                <span className="flex-1">
                  {t(`connections.provider.${provider}`)}
                </span>
                <span className="text-muted-foreground text-xs">
                  {t("connections.connectAction")}
                </span>
              </button>
            ),
          )}
        </section>
      ) : null}

      <p className="text-muted-foreground text-xs">
        {t("connections.note")}{" "}
        <Link className="underline" href="/connections">
          {t("connections.manageAll")}
        </Link>
      </p>

      <ConfirmRemove
        body={t("connections.disconnectBody")}
        busy={busy === leaving?.id}
        onCancel={() => setLeaving(null)}
        onConfirm={() => {
          if (leaving) void disconnect(leaving);
        }}
        open={leaving !== null}
        title={t("connections.disconnectTitle", { name: leaving?.name ?? "" })}
      />
    </div>
  );
}
