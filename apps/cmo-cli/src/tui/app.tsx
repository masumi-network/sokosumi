import { Box, Text, useApp, useInput } from "ink";
import {
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  type CmoHarness,
  SLASH_COMMANDS,
  type SlashCommandSpec,
} from "../harness/engine.js";

const IRIS = "#FF51FF";
const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

interface TranscriptEntry {
  id: string;
  role: "user" | "cuso" | "tool" | "system" | "error";
  title?: string;
  text: string;
  attachments?: string[];
}

export interface CmoTuiAppProps {
  harness: CmoHarness;
  cwd: string;
}

function matchingSlashCommands(input: string): SlashCommandSpec[] {
  if (!input.startsWith("/")) return [];
  const token = input.split(/\s+/)[0]?.toLowerCase() ?? "";
  if (input.includes(" ")) return [];
  return SLASH_COMMANDS.filter(
    (cmd) =>
      cmd.name.startsWith(token) ||
      cmd.aliases?.some((alias) => alias.startsWith(token)),
  ).slice(0, 6);
}

export function CmoTuiApp({ harness, cwd }: CmoTuiAppProps): ReactElement {
  const { exit } = useApp();
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [spinnerIdx, setSpinnerIdx] = useState(0);
  const [activeBrand, setActiveBrand] = useState(
    harness.activeBusinessName ?? harness.activeProjectId ?? "",
  );
  const [authed, setAuthed] = useState(harness.isAuthenticated);
  const [entries, setEntries] = useState<TranscriptEntry[]>(() => [
    {
      id: "welcome",
      role: "system",
      title: "Ready",
      text: harness.isAuthenticated
        ? "Connected to CMO.XYZ. Ask Cuso anything, attach local files with @file.md, or type /help."
        : "Not signed in yet. Type /login to connect your CMO.XYZ account, or /plans to inspect plans.",
    },
  ]);

  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => {
      setSpinnerIdx((i) => (i + 1) % SPINNER_FRAMES.length);
    }, 90);
    return () => clearInterval(timer);
  }, [busy]);

  // Sync active brand on mount when already authenticated
  useEffect(() => {
    if (!harness.isAuthenticated) return;
    void harness
      .syncProjects()
      .then((cusos) => {
        const current = cusos.find(
          (c) => c.projectId === harness.activeProjectId,
        );
        if (current) setActiveBrand(current.businessName);
      })
      .catch(() => undefined);
  }, [harness]);

  const suggestions = useMemo(() => matchingSlashCommands(input), [input]);

  const pushEntry = useCallback((entry: Omit<TranscriptEntry, "id">) => {
    setEntries((prev) => [
      ...prev.slice(-80),
      {
        ...entry,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      },
    ]);
  }, []);

  const submitPrompt = useCallback(
    async (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed || busy) return;

      setInput("");
      setHistory((prev) => [trimmed, ...prev.slice(0, 49)]);
      setHistoryIdx(-1);
      pushEntry({ role: "user", text: trimmed });
      setBusy(true);
      setStatusText(
        trimmed.startsWith("/")
          ? `Running ${trimmed.split(/\s+/)[0]}...`
          : "Sending to Cuso...",
      );

      try {
        const result = await harness.executeInput(trimmed, {
          onStatus: (msg) => setStatusText(msg),
          onToolStart: (toolName) => setStatusText(`Running ${toolName}...`),
          onProgress: (ev) => {
            if (ev.message) setStatusText(ev.message);
          },
        });

        setAuthed(harness.isAuthenticated);
        setActiveBrand(
          harness.activeBusinessName ?? harness.activeProjectId ?? "",
        );

        if (result.kind === "clear") {
          setEntries([]);
          return;
        }
        if (result.kind === "exit") {
          exit();
          return;
        }
        if (result.text) {
          pushEntry({
            role: result.kind,
            title: result.title,
            text: result.text,
            attachments: result.attachments,
          });
        }
      } catch (err) {
        pushEntry({
          role: "error",
          title: "Error",
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setBusy(false);
        setStatusText("");
      }
    },
    [busy, exit, harness, pushEntry],
  );

  useInput((char, key) => {
    if (key.ctrl && char === "c") {
      exit();
      return;
    }
    if (busy) return;

    if (key.return) {
      void submitPrompt(input);
      return;
    }
    if (key.tab && suggestions.length > 0) {
      const top = suggestions[0]!;
      setInput(`${top.name} `);
      return;
    }
    if (key.backspace || key.delete) {
      setInput((prev) => prev.slice(0, -1));
      return;
    }
    if (key.upArrow) {
      if (history.length === 0) return;
      const nextIdx = Math.min(history.length - 1, historyIdx + 1);
      setHistoryIdx(nextIdx);
      setInput(history[nextIdx] ?? "");
      return;
    }
    if (key.downArrow) {
      if (historyIdx <= 0) {
        setHistoryIdx(-1);
        setInput("");
        return;
      }
      const nextIdx = historyIdx - 1;
      setHistoryIdx(nextIdx);
      setInput(history[nextIdx] ?? "");
      return;
    }
    if (key.escape) {
      setInput("");
      setHistoryIdx(-1);
      return;
    }
    if (!key.ctrl && !key.meta && char) {
      setInput((prev) => prev + char);
    }
  });

  return (
    <Box flexDirection="column" paddingX={1} paddingY={1}>
      {/* Top Banner */}
      <Box
        borderStyle="round"
        borderColor={IRIS}
        paddingX={1}
        justifyContent="space-between"
      >
        <Box gap={2}>
          <Text bold color={IRIS}>
            CMO.XYZ
          </Text>
          <Text dimColor>Cuso CLI Harness</Text>
        </Box>
        <Box gap={2}>
          {activeBrand ? (
            <Text bold>{activeBrand}</Text>
          ) : (
            <Text dimColor>No brand selected</Text>
          )}
          <Text color={authed ? "green" : "yellow"}>
            {authed ? "● connected" : "○ signed out"}
          </Text>
        </Box>
      </Box>

      <Box marginTop={0} marginBottom={1} paddingX={1}>
        <Text dimColor>
          cwd: {cwd} · endpoint: {harness.mcpUrl}
        </Text>
      </Box>

      {/* Transcript */}
      <Box flexDirection="column" gap={1} marginBottom={1}>
        {entries.map((entry) => {
          const badgeColor =
            entry.role === "user"
              ? "cyan"
              : entry.role === "cuso"
                ? IRIS
                : entry.role === "tool"
                  ? "green"
                  : entry.role === "error"
                    ? "red"
                    : "gray";
          const label =
            entry.role === "user"
              ? "You"
              : entry.title ||
                (entry.role === "cuso"
                  ? "Cuso"
                  : entry.role === "error"
                    ? "Error"
                    : "System");

          return (
            <Box key={entry.id} flexDirection="column" paddingX={1}>
              <Box gap={1}>
                <Text bold color={badgeColor}>
                  {entry.role === "user" ? ">" : "●"} {label}
                </Text>
                {entry.attachments && entry.attachments.length > 0 ? (
                  <Text dimColor>
                    (attached: {entry.attachments.join(", ")})
                  </Text>
                ) : null}
              </Box>
              <Box paddingLeft={2}>
                <Text color={entry.role === "error" ? "red" : undefined}>
                  {entry.text}
                </Text>
              </Box>
            </Box>
          );
        })}
      </Box>

      {/* Active Spinner */}
      {busy ? (
        <Box paddingX={1} marginBottom={1} gap={1}>
          <Text color={IRIS}>{SPINNER_FRAMES[spinnerIdx]}</Text>
          <Text dimColor>{statusText || "Working..."}</Text>
        </Box>
      ) : null}

      {/* Prompt Input Box */}
      <Box borderStyle="single" borderColor={busy ? "gray" : IRIS} paddingX={1}>
        <Text bold color={IRIS}>
          cmo&gt;{" "}
        </Text>
        <Text>{input}</Text>
        {!busy ? <Text inverse> </Text> : null}
      </Box>

      {/* Autocomplete / Footer Hint */}
      {suggestions.length > 0 && !busy ? (
        <Box flexDirection="column" paddingX={1} marginTop={0}>
          {suggestions.map((cmd, idx) => (
            <Text
              key={cmd.name}
              dimColor={idx > 0}
              color={idx === 0 ? IRIS : undefined}
            >
              {cmd.usage.padEnd(26)} {cmd.description}
            </Text>
          ))}
        </Box>
      ) : (
        <Box paddingX={1}>
          <Text dimColor>
            Enter to send · Tab to complete /commands · @file.md to attach ·
            Ctrl+C to exit
          </Text>
        </Box>
      )}
    </Box>
  );
}
