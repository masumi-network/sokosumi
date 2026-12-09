import { Box, Text, useApp, useInput } from "ink";
import {
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { openExternalUrl } from "../auth/oauth.js";
import {
  type CmoHarness,
  redactInput,
  SLASH_COMMANDS,
  type SlashCommandSpec,
} from "../harness/engine.js";
import type { OnboardingOverview } from "../onboarding/state.js";
import { CmoOnboardingWizard } from "../onboarding/wizard.js";

const IRIS = "#FF51FF";
const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

const CMO_LOGO_LINES: ReadonlyArray<{ cmo: string; xyz: string }> = [
  {
    cmo: " ██████╗ ███╗   ███╗  ██████╗ ",
    xyz: "      ██╗  ██╗ ██╗   ██╗ ███████╗",
  },
  {
    cmo: "██╔════╝ ████╗ ████║ ██╔═══██╗",
    xyz: "      ╚██╗██╔╝ ╚██╗ ██╔╝ ╚══███╔╝",
  },
  {
    cmo: "██║      ██╔████╔██║ ██║   ██║",
    xyz: "       ╚███╔╝   ╚████╔╝    ███╔╝ ",
  },
  {
    cmo: "██║      ██║╚██╔╝██║ ██║   ██║",
    xyz: "       ██╔██╗    ╚██╔╝    ███╔╝  ",
  },
  {
    cmo: "╚██████╗ ██║ ╚═╝ ██║ ╚██████╔╝",
    xyz: "  ██╗ ██╔╝ ██╗    ██║    ███████╗",
  },
  {
    cmo: " ╚═════╝ ╚═╝     ╚═╝  ╚═════╝ ",
    xyz: "  ╚═╝ ╚═╝  ╚═╝    ╚═╝    ╚══════╝",
  },
];

const QUICK_COMMANDS_AUTHED: ReadonlyArray<{ cmd: string; hint: string }> = [
  { cmd: "/init", hint: "onboarding wizard" },
  { cmd: "/status", hint: "brand overview" },
  { cmd: "/brand", hint: "Brand Brain" },
  { cmd: "/plan", hint: "strategy" },
  { cmd: "/calendar", hint: "schedule" },
  { cmd: "/seo", hint: "SEO audit" },
  { cmd: "/help", hint: "all commands" },
];

const QUICK_COMMANDS_ANON: ReadonlyArray<{ cmd: string; hint: string }> = [
  { cmd: "/init", hint: "guided setup" },
  { cmd: "/login", hint: "sign in via OAuth" },
  { cmd: "/plans", hint: "view plans" },
  { cmd: "/help", hint: "all commands" },
];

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
  startInWizard?: boolean;
  /** Automatically launch the onboarding wizard when signed out or mid-onboarding. Defaults to true. */
  autoWizard?: boolean;
  initialUrl?: string;
  initialBrandName?: string;
  initialSelfiePath?: string;
  openUrl?: (url: string) => void;
  noOpen?: boolean;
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

export function CmoTuiApp({
  harness,
  cwd,
  startInWizard = false,
  autoWizard = true,
  initialUrl,
  initialBrandName,
  initialSelfiePath,
  openUrl,
  noOpen,
}: CmoTuiAppProps): ReactElement {
  const { exit } = useApp();
  const [wizardOpen, setWizardOpen] = useState(
    startInWizard || (autoWizard && !harness.isAuthenticated),
  );
  const [wizardCompletedInSession, setWizardCompletedInSession] =
    useState(false);
  const [wizardUrl, setWizardUrl] = useState<string | undefined>(initialUrl);
  const [wizardBrand, setWizardBrand] = useState<string | undefined>(
    initialBrandName,
  );
  const [pendingStage, setPendingStage] = useState<string | null>(null);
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
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);
  const showWelcome = entries.length === 0;

  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => {
      setSpinnerIdx((i) => (i + 1) % SPINNER_FRAMES.length);
    }, 90);
    return () => clearInterval(timer);
  }, [busy]);

  // Sync active brand & onboarding stage on mount when already authenticated;
  // auto-resume the onboarding wizard if setup is still in progress.
  useEffect(() => {
    if (!harness.isAuthenticated || wizardOpen) return;
    void harness
      .syncProjects()
      .then(async (cusos) => {
        const current = cusos.find(
          (c) => c.projectId === harness.activeProjectId,
        );
        if (current) {
          setActiveBrand(current.businessName);
          const ov = await harness.client
            .callTool<OnboardingOverview>("cuso_get_status", {
              projectId: current.projectId,
              section: "overview",
            })
            .catch(() => null);
          const stage = ov?.data?.stage ?? null;
          const incomplete = Boolean(stage && stage !== "active");
          setPendingStage(incomplete ? stage : null);
          if (incomplete && autoWizard && !wizardCompletedInSession) {
            setWizardOpen(true);
          }
        } else if (cusos.length === 0) {
          setPendingStage("no_brand");
          if (autoWizard && !wizardCompletedInSession) {
            setWizardOpen(true);
          }
        }
      })
      .catch(() => undefined);
  }, [autoWizard, harness, wizardCompletedInSession, wizardOpen]);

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
      const shown = redactInput(trimmed);
      if (shown === trimmed)
        setHistory((prev) => [trimmed, ...prev.slice(0, 49)]);
      setHistoryIdx(-1);
      pushEntry({ role: "user", text: shown });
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
          openUrl: noOpen ? undefined : (openUrl ?? openExternalUrl),
        });

        setAuthed(harness.isAuthenticated);
        setActiveBrand(
          harness.activeBusinessName ?? harness.activeProjectId ?? "",
        );

        if (result.kind === "clear") {
          setEntries([]);
          return;
        }
        if (result.kind === "init") {
          const payload = (result.data ?? {}) as {
            websiteUrl?: string;
            businessName?: string;
          };
          setWizardUrl(payload.websiteUrl);
          setWizardBrand(payload.businessName);
          setWizardOpen(true);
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
    [busy, exit, harness, noOpen, openUrl, pushEntry],
  );

  useInput(
    (char, key) => {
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
    },
    { isActive: !wizardOpen },
  );

  if (wizardOpen) {
    return (
      <CmoOnboardingWizard
        harness={harness}
        cwd={cwd}
        initialUrl={wizardUrl}
        initialBrandName={wizardBrand}
        initialSelfiePath={initialSelfiePath}
        openUrl={openUrl}
        noOpen={noOpen}
        onComplete={(completedOverview) => {
          setWizardOpen(false);
          setWizardCompletedInSession(true);
          setWizardUrl(undefined);
          setWizardBrand(undefined);
          setAuthed(harness.isAuthenticated);
          setActiveBrand(
            completedOverview?.businessName ??
              harness.activeBusinessName ??
              harness.activeProjectId ??
              "",
          );
          setPendingStage(null);
          pushEntry({
            role: "system",
            title: "Onboarding Ready",
            text: completedOverview?.businessName
              ? `${completedOverview.businessName} is ready. Ask Cuso anything or run /status.`
              : "Setup ready. Ask Cuso anything or run /status.",
          });
        }}
      />
    );
  }

  return (
    <Box flexDirection="column" paddingX={1} paddingY={1}>
      {showWelcome ? (
        /* Full ASCII Welcome Screen */
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor={IRIS}
          paddingX={2}
          paddingY={1}
          marginBottom={1}
        >
          <Box flexDirection="column" marginBottom={1}>
            {CMO_LOGO_LINES.map((line, idx) => (
              <Box key={idx}>
                <Text bold>{line.cmo}</Text>
                <Text bold color={IRIS}>
                  {line.xyz}
                </Text>
              </Box>
            ))}
          </Box>

          <Box justifyContent="space-between" marginBottom={1}>
            <Text dimColor>Your AI CMO in the terminal · powered by Cuso</Text>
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

          <Box flexDirection="column" gap={0}>
            {pendingStage ? (
              <Box marginBottom={1}>
                <Text color="yellow">
                  Setup in progress ({pendingStage.replaceAll("_", " ")}) — run{" "}
                  <Text bold color={IRIS}>
                    /init
                  </Text>{" "}
                  to continue onboarding.
                </Text>
              </Box>
            ) : null}
            <Text dimColor>
              {authed
                ? "Ask Cuso anything, attach local files with @file.md, or run a command:"
                : "Type /init to start guided setup, /login to sign in, or /plans to inspect plans."}
            </Text>
            <Box marginTop={1} flexWrap="wrap" gap={2}>
              {(authed ? QUICK_COMMANDS_AUTHED : QUICK_COMMANDS_ANON).map(
                (item) => (
                  <Text key={item.cmd}>
                    <Text bold color={IRIS}>
                      {item.cmd}
                    </Text>{" "}
                    <Text dimColor>{item.hint}</Text>
                  </Text>
                ),
              )}
            </Box>
          </Box>
        </Box>
      ) : (
        /* Compact Top Header once conversation begins */
        <>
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
              <Text dimColor>Cuso CLI</Text>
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
        </>
      )}

      {/* Transcript */}
      {entries.length > 0 ? (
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
      ) : null}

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
        <Text>{redactInput(input)}</Text>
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
