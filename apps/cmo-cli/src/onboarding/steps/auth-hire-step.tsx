import { Box, Text, useInput } from "ink";
import { type ReactElement, useEffect, useEffectEvent, useState } from "react";
import type { CmoHarness } from "../../harness/engine.js";
import type { CusoProjectSummary } from "../../harness/format.js";
import { IRIS } from "../../tui/theme.js";

export interface AuthHireStepProps {
  harness: CmoHarness;
  authenticated: boolean;
  cusos: CusoProjectSummary[];
  initialUrl?: string;
  initialBrandName?: string;
  openUrl?: (url: string) => void;
  noOpen?: boolean;
  onHiredOrSelected: (projectId: string, businessName: string) => void;
  onAuthUpdated: (cusos: CusoProjectSummary[]) => void;
}

export function AuthHireStep({
  harness,
  authenticated,
  cusos,
  initialUrl,
  initialBrandName,
  openUrl,
  noOpen,
  onHiredOrSelected,
  onAuthUpdated,
}: AuthHireStepProps): ReactElement {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [authUrlShown, setAuthUrlShown] = useState<string | null>(null);

  // When authenticated with existing brands and no explicit --url, allow resume or new
  const [creatingNew, setCreatingNew] = useState(
    Boolean(initialUrl) || cusos.length === 0,
  );
  const [selectedIdx, setSelectedIdx] = useState(0);

  // Hire form state
  const [field, setField] = useState<"url" | "name">("url");
  const [urlInput, setUrlInput] = useState(initialUrl ?? "");
  const [nameInput, setNameInput] = useState(initialBrandName ?? "");
  const [autoSubmitted, setAutoSubmitted] = useState(false);

  const safeOpenUrl = (url: string) => {
    setAuthUrlShown(url);
    if (!noOpen) {
      openUrl?.(url);
    }
  };

  const runAuth = async (prompt: "create" | "login") => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setStatus(
      prompt === "create"
        ? "Opening CMO.XYZ sign-up in your browser..."
        : "Opening CMO.XYZ sign-in in your browser...",
    );
    try {
      const nextCusos = await harness.loginWithBrowser(
        {
          onStatus: (msg) => setStatus(msg),
          openUrl: safeOpenUrl,
        },
        { prompt },
      );
      onAuthUpdated(nextCusos);
      if (nextCusos.length === 0 || initialUrl) {
        setCreatingNew(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setStatus("");
    }
  };

  const submitHire = async (rawUrl: string, rawName?: string) => {
    const trimmedUrl = rawUrl.trim();
    if (!trimmedUrl) {
      setError("Enter a website URL (e.g. https://acme.com).");
      return;
    }
    setBusy(true);
    setError(null);
    setStatus(`Hiring Cuso for ${trimmedUrl}...`);
    try {
      const created = await harness.hireBrand(
        trimmedUrl,
        rawName?.trim() || undefined,
        {
          onStatus: (msg) => setStatus(msg),
        },
      );
      onHiredOrSelected(created.projectId, created.businessName);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
      setStatus("");
    }
  };

  const hireInitialUrl = useEffectEvent((url: string) => {
    void submitHire(url, initialBrandName);
  });

  // If authenticated and caller explicitly passed `cmo init https://acme.com`, hire right away
  useEffect(() => {
    if (authenticated && initialUrl && !autoSubmitted && !busy) {
      setAutoSubmitted(true);
      hireInitialUrl(initialUrl);
    }
  }, [authenticated, initialUrl, autoSubmitted, busy]);

  useInput((char, key) => {
    if (busy) return;

    if (!authenticated) {
      if (char === "s" || char === "S" || key.return) {
        void runAuth("create");
        return;
      }
      if (char === "l" || char === "L") {
        void runAuth("login");
        return;
      }
      return;
    }

    // Authenticated brand picker (resume existing vs add new)
    if (!creatingNew && cusos.length > 0) {
      if (key.upArrow) {
        setSelectedIdx((i) => Math.max(0, i - 1));
        return;
      }
      if (key.downArrow) {
        setSelectedIdx((i) => Math.min(cusos.length, i + 1));
        return;
      }
      if (char === "n" || char === "N") {
        setCreatingNew(true);
        setField("url");
        return;
      }
      if (key.return) {
        if (selectedIdx === cusos.length) {
          setCreatingNew(true);
          setField("url");
          return;
        }
        const chosen = cusos[selectedIdx];
        if (chosen) {
          void harness
            .selectProject(chosen.projectId)
            .then(() =>
              onHiredOrSelected(chosen.projectId, chosen.businessName),
            )
            .catch((err) =>
              setError(err instanceof Error ? err.message : String(err)),
            );
        }
      }
      return;
    }

    // Website URL / Brand name text input
    if (key.return) {
      if (field === "url") {
        if (!urlInput.trim()) {
          setError("Enter a website URL first.");
          return;
        }
        setError(null);
        setField("name");
        return;
      }
      void submitHire(urlInput, nameInput);
      return;
    }
    if (key.escape && field === "name") {
      setField("url");
      return;
    }
    if (key.backspace || key.delete) {
      if (field === "url") {
        setUrlInput((prev) => prev.slice(0, -1));
      } else {
        setNameInput((prev) => prev.slice(0, -1));
      }
      return;
    }
    if (!key.ctrl && !key.meta && char) {
      if (field === "url") {
        setUrlInput((prev) => prev + char);
      } else {
        setNameInput((prev) => prev + char);
      }
    }
  });

  if (!authenticated) {
    return (
      <Box flexDirection="column" gap={1}>
        <Text bold>Sign in or create your CMO.XYZ account</Text>
        <Text dimColor>
          We will open a quick browser login, then run the full onboarding flow
          right here in your terminal.
        </Text>
        {authUrlShown ? (
          <Text dimColor>
            {noOpen ? "Open this link in your browser: " : "Browser URL: "}
            <Text color={IRIS}>{authUrlShown}</Text>
          </Text>
        ) : null}
        {status ? <Text color={IRIS}>{status}</Text> : null}
        {error ? <Text color="red">{error}</Text> : null}
        <Box marginTop={1} gap={3}>
          <Text>
            <Text bold color={IRIS}>
              [Enter / s]
            </Text>{" "}
            Sign up
          </Text>
          <Text>
            <Text bold color={IRIS}>
              [l]
            </Text>{" "}
            Sign in (existing account)
          </Text>
        </Box>
      </Box>
    );
  }

  if (!creatingNew && cusos.length > 0) {
    return (
      <Box flexDirection="column" gap={1}>
        <Text bold>Choose a brand to continue or hire Cuso for a new site</Text>
        <Box flexDirection="column" marginTop={0}>
          {cusos.map((cuso, idx) => {
            const selected = idx === selectedIdx;
            return (
              <Text
                key={cuso.projectId}
                color={selected ? IRIS : undefined}
                bold={selected}
              >
                {selected ? "> " : "  "}
                {cuso.businessName}
                {cuso.hiring ? " (setup in progress)" : ""}
                {cuso.websiteUrl ? ` · ${cuso.websiteUrl}` : ""}
              </Text>
            );
          })}
          <Text
            color={selectedIdx === cusos.length ? IRIS : undefined}
            bold={selectedIdx === cusos.length}
          >
            {selectedIdx === cusos.length ? "> " : "  "}+ Hire Cuso for a new
            website
          </Text>
        </Box>
        {error ? <Text color="red">{error}</Text> : null}
        <Box marginTop={1} gap={3}>
          <Text dimColor>
            [Up/Down] Select · [Enter] Continue · [n] New site
          </Text>
        </Box>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" gap={1}>
      <Text bold>What website should Cuso market?</Text>
      <Text dimColor>
        Cuso will research your site, build your Brand Brain, and write a 4-week
        marketing strategy for free before you pick a plan.
      </Text>

      <Box flexDirection="column" marginTop={1} gap={0}>
        <Text color={field === "url" ? IRIS : undefined}>
          Website URL: {urlInput}
          {field === "url" && !busy ? <Text inverse> </Text> : null}
        </Text>
        {field === "name" ? (
          <Text color={IRIS}>
            Brand name (optional, Enter to auto-detect): {nameInput}
            {!busy ? <Text inverse> </Text> : null}
          </Text>
        ) : null}
      </Box>

      {status ? <Text color={IRIS}>{status}</Text> : null}
      {error ? <Text color="red">{error}</Text> : null}

      <Box marginTop={1}>
        <Text dimColor>
          {field === "url"
            ? "[Enter] Next · Ctrl+C to exit"
            : "[Enter] Start research · [Esc] Back to URL"}
        </Text>
      </Box>
    </Box>
  );
}
