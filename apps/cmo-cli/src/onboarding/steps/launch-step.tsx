import { Box, Text, useInput } from "ink";
import { type ReactElement, useCallback, useEffect, useState } from "react";
import type { CmoHarness } from "../../harness/engine.js";
import {
  buildLaunchChannelRows,
  type LaunchChannelRow,
} from "../formatters.js";
import {
  type ChannelsStatusResponse,
  type OnboardingOverview,
  readSelfiePhotoBase64,
  type StrategyStatusResponse,
} from "../state.js";

const IRIS = "#FF51FF";
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

type LaunchMode =
  | "list"
  | "connecting"
  | "selfie_path"
  | "selfie_consent"
  | "confirm_skip";

export interface LaunchStepProps {
  harness: CmoHarness;
  projectId: string;
  cwd: string;
  overview: OnboardingOverview;
  initialSelfiePath?: string;
  openUrl?: (url: string) => void;
  noOpen?: boolean;
  onRefresh: () => Promise<OnboardingOverview | null>;
  onFinish: () => void;
}

export function LaunchStep({
  harness,
  projectId,
  cwd,
  overview,
  initialSelfiePath,
  openUrl,
  noOpen,
  onRefresh,
  onFinish,
}: LaunchStepProps): ReactElement {
  const [channelsStatus, setChannelsStatus] =
    useState<ChannelsStatusResponse | null>(null);
  const [strategyData, setStrategyData] =
    useState<StrategyStatusResponse | null>(null);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [mode, setMode] = useState<LaunchMode>("list");
  const [connectingProvider, setConnectingProvider] = useState<string | null>(
    null,
  );
  const [connectUrl, setConnectUrl] = useState<string | null>(null);
  const [selfieInput, setSelfieInput] = useState(initialSelfiePath ?? "");
  const [spinnerIdx, setSpinnerIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Loading channels...");
  const [error, setError] = useState<string | null>(null);

  const loadChannels = useCallback(async () => {
    try {
      const [chRes, stRes] = await Promise.all([
        harness.client.callTool<ChannelsStatusResponse>("cuso_get_status", {
          projectId,
          section: "channels",
        }),
        harness.client
          .callTool<StrategyStatusResponse>("cuso_get_status", {
            projectId,
            section: "strategy",
          })
          .catch(() => ({ data: null })),
      ]);
      setChannelsStatus(chRes.data);
      if (stRes.data) setStrategyData(stRes.data);
      return chRes.data;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setStatus("");
    }
  }, [harness, projectId]);

  useEffect(() => {
    void loadChannels();
  }, [loadChannels]);

  useEffect(() => {
    if (mode !== "connecting" && !busy) return;
    const t = setInterval(() => {
      setSpinnerIdx((i) => (i + 1) % SPINNER.length);
    }, 90);
    return () => clearInterval(t);
  }, [mode, busy]);

  // Poll while OAuth connect is open in browser
  useEffect(() => {
    if (mode !== "connecting" || !connectingProvider) return;
    let cancelled = false;
    const poll = async () => {
      while (!cancelled) {
        await new Promise((r) => setTimeout(r, 2_000));
        if (cancelled) return;
        const latest = await loadChannels();
        const isNowConnected = (latest?.channels ?? []).some(
          (ch) =>
            ch.status === "ACTIVE" &&
            ch.provider.toLowerCase() === connectingProvider.toLowerCase(),
        );
        if (isNowConnected) {
          setMode("list");
          setConnectingProvider(null);
          setConnectUrl(null);
          await onRefresh();
          return;
        }
      }
    };
    void poll();
    return () => {
      cancelled = true;
    };
  }, [mode, connectingProvider, loadChannels, onRefresh]);

  const rows: LaunchChannelRow[] = buildLaunchChannelRows({
    channelsStatus,
    calendar: strategyData?.strategy?.calendar,
    strategyChannels: strategyData?.strategy?.channels,
  });

  const presenterSet = Boolean(
    channelsStatus?.presenterSet ?? overview.presenterSet,
  );
  const connectedCount = rows.filter((r) => r.connected).length;

  const connectRow = async (row: LaunchChannelRow) => {
    if (!row.isSocial || busy) return;
    setBusy(true);
    setError(null);
    setStatus(`Creating OAuth link for ${row.label}...`);
    try {
      const res = await harness.client.callTool<{ connectUrl?: string }>(
        "cuso_connect_channel",
        {
          projectId,
          provider: row.channel,
          action: row.connected ? "reconnect" : "connect",
          ...(row.connected && row.connectionId
            ? { socialConnectionId: row.connectionId }
            : {}),
        },
      );
      const url = res.data?.connectUrl;
      if (!url) throw new Error(`Could not create OAuth URL for ${row.label}.`);
      setConnectUrl(url);
      setConnectingProvider(row.channel);
      if (!noOpen) openUrl?.(url);
      setMode("connecting");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setStatus("");
    }
  };

  const setRowMode = async (
    row: LaunchChannelRow,
    nextMode: "manual" | "dismissed" | "parked",
  ) => {
    if (!row.isSocial || row.connected || busy) return;
    setBusy(true);
    setError(null);
    setStatus(`Updating ${row.label} to ${nextMode}...`);
    try {
      await harness.client.callTool("cuso_channel_mode", {
        projectId,
        channel: row.channel,
        mode: nextMode,
      });
      await loadChannels();
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setStatus("");
    }
  };

  const uploadSelfie = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setStatus("Uploading presenter photo...");
    try {
      const { base64 } = await readSelfiePhotoBase64(selfieInput, cwd);
      await harness.client.callTool("cuso_presenter", {
        projectId,
        action: "set",
        photoBase64: base64,
        consent: true,
      });
      setMode("list");
      await loadChannels();
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setMode("list");
    } finally {
      setBusy(false);
      setStatus("");
    }
  };

  const clearSelfie = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setStatus("Removing presenter photo...");
    try {
      await harness.client.callTool("cuso_presenter", {
        projectId,
        action: "clear",
      });
      await loadChannels();
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setStatus("");
    }
  };

  useInput((char, key) => {
    if (busy) return;

    if (mode === "connecting") {
      if (key.escape) {
        setMode("list");
        setConnectingProvider(null);
      }
      return;
    }

    if (mode === "confirm_skip") {
      if (char === "y" || char === "Y" || key.return) {
        onFinish();
        return;
      }
      if (char === "n" || char === "N" || key.escape) {
        setMode("list");
      }
      return;
    }

    if (mode === "selfie_consent") {
      if (char === "y" || char === "Y" || key.return) {
        void uploadSelfie();
        return;
      }
      if (char === "n" || char === "N" || key.escape) {
        setMode("list");
      }
      return;
    }

    if (mode === "selfie_path") {
      if (key.escape) {
        setMode("list");
        return;
      }
      if (key.return) {
        if (!selfieInput.trim()) {
          setError("Enter a path to a JPEG, PNG, or WebP photo (under 3 MB).");
          return;
        }
        setError(null);
        setMode("selfie_consent");
        return;
      }
      if (key.backspace || key.delete) {
        setSelfieInput((prev) => prev.slice(0, -1));
        return;
      }
      if (!key.ctrl && !key.meta && char) {
        setSelfieInput((prev) => prev + char);
      }
      return;
    }

    // List controls
    if (key.upArrow) {
      setSelectedIdx((i) => Math.max(0, i - 1));
      return;
    }
    if (key.downArrow) {
      setSelectedIdx((i) => Math.min(Math.max(0, rows.length - 1), i + 1));
      return;
    }
    if (char >= "1" && char <= "9") {
      const idx = Number(char) - 1;
      const target = rows[idx];
      if (target) {
        setSelectedIdx(idx);
        if (target.isSocial) void connectRow(target);
      }
      return;
    }
    if (key.return) {
      const target = rows[selectedIdx];
      if (target?.isSocial) {
        void connectRow(target);
      }
      return;
    }
    if (char === "m" || char === "M") {
      const target = rows[selectedIdx];
      if (target && target.isSocial && !target.connected) {
        void setRowMode(target, target.mode === "manual" ? "parked" : "manual");
      }
      return;
    }
    if (char === "x" || char === "X") {
      const target = rows[selectedIdx];
      if (target && target.isSocial && !target.connected) {
        void setRowMode(
          target,
          target.mode === "dismissed" ? "parked" : "dismissed",
        );
      }
      return;
    }
    if (char === "p" || char === "P") {
      if (presenterSet) {
        void clearSelfie();
      } else {
        setMode("selfie_path");
      }
      return;
    }
    if (char === "s" || char === "S") {
      if (connectedCount === 0) {
        setMode("confirm_skip");
      } else {
        onFinish();
      }
      return;
    }
    if (char === "d" || char === "D") {
      onFinish();
    }
  });

  const renderModeBadge = (row: LaunchChannelRow) => {
    switch (row.mode) {
      case "connected":
        return `[x] Connected${row.handle ? ` (${row.handle})` : ""} -> generating`;
      case "no_oauth":
        return "[*] No OAuth needed -> generating";
      case "manual":
        return "[M] Manual drafts -> generating";
      case "dismissed":
        return "[-] Hidden (0 credits)";
      case "parked":
        return "[ ] Parked (0 credits until connected)";
    }
  };

  return (
    <Box flexDirection="column" gap={1}>
      <Text bold>Connect channels to start generating posts</Text>
      <Text dimColor>
        Cuso only generates posts &amp; media for connected (or manual)
        channels. Unconnected channels stay parked at 0 credits until you
        connect them.
      </Text>

      <Box flexDirection="column" marginTop={0}>
        {rows.map((row, idx) => {
          const selected = idx === selectedIdx;
          const postsLabel =
            row.plannedPosts > 0
              ? `${String(row.plannedPosts).padStart(2)} planned · `
              : "";
          return (
            <Text
              key={row.channel}
              color={
                selected
                  ? IRIS
                  : row.mode === "connected" || row.mode === "no_oauth"
                    ? "green"
                    : undefined
              }
              dimColor={!selected && row.mode === "dismissed"}
              bold={selected}
            >
              {selected ? "> " : "  "}
              {idx + 1}. {row.label.padEnd(11)} {postsLabel}
              {renderModeBadge(row)}
            </Text>
          );
        })}
      </Box>

      <Text dimColor>
        Talking-video presenter:{" "}
        <Text color={presenterSet ? "green" : undefined}>
          {presenterSet
            ? "Owner photo set ([p] to remove)"
            : "Stock presenter ([p] to upload your photo)"}
        </Text>
      </Text>

      {mode === "connecting" && connectUrl ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={IRIS}
          paddingX={1}
        >
          <Box gap={1}>
            <Text color={IRIS}>{SPINNER[spinnerIdx]}</Text>
            <Text bold>
              Waiting for {connectingProvider} OAuth in browser...
            </Text>
          </Box>
          <Text dimColor>
            {noOpen ? "Open link: " : "Link: "}
            <Text color={IRIS}>{connectUrl}</Text>
          </Text>
          <Text dimColor>[Esc] Cancel waiting</Text>
        </Box>
      ) : null}

      {mode === "selfie_path" ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={IRIS}
          paddingX={1}
        >
          <Text bold color={IRIS}>
            Path to your photo (JPEG, PNG, or WebP, under 3 MB):
          </Text>
          <Text>
            &gt; {selfieInput}
            <Text inverse> </Text>
          </Text>
          <Text dimColor>[Enter] Continue · [Esc] Cancel</Text>
        </Box>
      ) : null}

      {mode === "selfie_consent" ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={IRIS}
          paddingX={1}
        >
          <Text bold color={IRIS}>
            Confirm consent to use this photo in Cuso&apos;s talking videos?
            [y/N]
          </Text>
          <Text dimColor>File: {selfieInput}</Text>
          <Text dimColor>
            [y / Enter] Confirm &amp; upload · [n / Esc] Cancel
          </Text>
        </Box>
      ) : null}

      {mode === "confirm_skip" ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={IRIS}
          paddingX={1}
        >
          <Text bold color={IRIS}>
            Skip connecting social channels for now? [y/N]
          </Text>
          <Text dimColor>
            Cuso will generate your non-social pieces plus 2 sample posts on
            your top channel, and park the rest at 0 credits until you connect.
          </Text>
          <Text dimColor>
            [y / Enter] Skip &amp; open Cuso · [n / Esc] Go back
          </Text>
        </Box>
      ) : null}

      {status ? <Text color={IRIS}>{status}</Text> : null}
      {error ? <Text color="red">{error}</Text> : null}

      {mode === "list" ? (
        <Box marginTop={1}>
          <Text dimColor>
            [Enter / 1-9] Connect · [m] Toggle manual · [x] Hide/Restore · [p]
            Presenter photo · [s] Skip · [d] Done
          </Text>
        </Box>
      ) : null}
    </Box>
  );
}
