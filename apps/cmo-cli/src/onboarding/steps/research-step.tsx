import { Box, Text, useInput } from "ink";
import { type ReactElement, useEffect, useState } from "react";
import type { CmoHarness } from "../../harness/engine.js";
import type { OnboardingOverview } from "../state.js";

const IRIS = "#FF51FF";
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export interface ResearchStepProps {
  harness: CmoHarness;
  projectId: string;
  overview: OnboardingOverview;
  onRefresh: () => Promise<OnboardingOverview | null>;
}

export function ResearchStep({
  harness,
  projectId,
  overview,
  onRefresh,
}: ResearchStepProps): ReactElement {
  const [spinnerIdx, setSpinnerIdx] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [progressMsg, setProgressMsg] = useState(
    overview.activity?.label ?? "Reading your website and market...",
  );
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const failed = overview.learning === "failed";

  useEffect(() => {
    if (failed) return;
    const spin = setInterval(() => {
      setSpinnerIdx((i) => (i + 1) % SPINNER.length);
    }, 90);
    const clock = setInterval(() => {
      setElapsedSec((s) => s + 1);
    }, 1_000);
    return () => {
      clearInterval(spin);
      clearInterval(clock);
    };
  }, [failed]);

  useEffect(() => {
    if (failed) return;
    let cancelled = false;
    const controller = new AbortController();

    const loop = async () => {
      while (!cancelled) {
        try {
          await harness.client.callTool(
            "cuso_wait",
            {
              projectId,
              target: "research",
              timeoutSeconds: 18,
            },
            {
              signal: controller.signal,
              onProgress: (ev) => {
                if (ev.message && !cancelled) setProgressMsg(ev.message);
              },
            },
          );
          if (cancelled) return;
          const next = await onRefresh();
          if (
            !next ||
            next.stage !== "researching" ||
            next.learning === "failed"
          ) {
            return;
          }
        } catch (err) {
          if (cancelled) return;
          setError(err instanceof Error ? err.message : String(err));
          await new Promise((r) => setTimeout(r, 3_000));
        }
      }
    };

    void loop();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [failed, harness, onRefresh, projectId]);

  useInput((char) => {
    if (!failed || retrying) return;
    if (char === "r" || char === "R") {
      setRetrying(true);
      setError(null);
      setProgressMsg("Restarting Brand Brain research...");
      void harness.client
        .callTool("cuso_brand_update", {
          projectId,
          action: "retry_research",
        })
        .then(() => onRefresh())
        .catch((err) =>
          setError(err instanceof Error ? err.message : String(err)),
        )
        .finally(() => setRetrying(false));
    }
  });

  const saved = overview.work?.sectionsSaved ?? 0;
  const total = overview.work?.sectionsTotal ?? 0;
  const steps = overview.work?.recentSteps ?? [];

  return (
    <Box flexDirection="column" gap={1}>
      <Box justifyContent="space-between">
        <Box gap={1}>
          <Text color={failed ? "red" : IRIS}>
            {failed ? "!" : SPINNER[spinnerIdx]}
          </Text>
          <Text bold>
            {failed
              ? `Research stalled for ${overview.businessName}`
              : `Learning ${overview.businessName}${overview.websiteUrl ? ` (${overview.websiteUrl})` : ""}...`}
          </Text>
        </Box>
        {total > 0 ? (
          <Text dimColor>
            {saved} / {total} sections
          </Text>
        ) : null}
      </Box>

      {steps.length > 0 ? (
        <Box flexDirection="column" paddingLeft={2}>
          {steps.map((step, idx) => {
            const done = step.status === "done" || step.status === "completed";
            const running =
              step.status === "running" || step.status === "in_progress";
            return (
              <Text
                key={`${step.label}-${idx}`}
                color={done ? "green" : running ? IRIS : undefined}
                dimColor={!done && !running}
              >
                {done ? "[x]" : running ? "[~]" : "[ ]"} {step.label}
              </Text>
            );
          })}
        </Box>
      ) : (
        <Box paddingLeft={2}>
          <Text dimColor>{progressMsg}</Text>
        </Box>
      )}

      {error ? <Text color="red">{error}</Text> : null}

      <Box marginTop={1}>
        {failed ? (
          <Text>
            <Text bold color={IRIS}>
              [r]
            </Text>{" "}
            Retry research · <Text dimColor>Ctrl+C to exit</Text>
          </Text>
        ) : (
          <Text dimColor>
            Elapsed: {elapsedSec}s · Ctrl+C anytime (resume later with `cmo
            init`)
          </Text>
        )}
      </Box>
    </Box>
  );
}
