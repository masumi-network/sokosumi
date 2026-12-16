import { Box, Text, useApp, useInput } from "ink";
import {
  type ReactElement,
  useCallback,
  useEffect,
  useEffectEvent,
  useState,
} from "react";
import type { CmoHarness } from "../harness/engine.js";
import type { CusoProjectSummary } from "../harness/format.js";
import { IRIS } from "../tui/theme.js";
import {
  deriveWizardStep,
  type OnboardingOverview,
  stepNumberForWizardStep,
  type WizardStep,
} from "./state.js";
import { AuthHireStep } from "./steps/auth-hire-step.js";
import { BrandStep } from "./steps/brand-step.js";
import { LaunchStep } from "./steps/launch-step.js";
import { ResearchStep } from "./steps/research-step.js";
import { StrategyStep } from "./steps/strategy-step.js";
import { SubscribeStep } from "./steps/subscribe-step.js";

const STEPPER_LABELS = [
  "1 Research",
  "2 Brand",
  "3 Strategy",
  "4 Plan",
  "5 Launch",
] as const;

export interface CmoOnboardingWizardProps {
  harness: CmoHarness;
  cwd: string;
  initialUrl?: string;
  initialBrandName?: string;
  initialSelfiePath?: string;
  openUrl?: (url: string) => void;
  noOpen?: boolean;
  /** Optional callback when onboarding completes (e.g. hand off to CmoTuiApp). */
  onComplete?: (overview: OnboardingOverview | null) => void;
}

export function CmoOnboardingWizard({
  harness,
  cwd,
  initialUrl,
  initialBrandName,
  initialSelfiePath,
  openUrl,
  noOpen,
  onComplete,
}: CmoOnboardingWizardProps): ReactElement {
  const { exit } = useApp();
  const [authenticated, setAuthenticated] = useState(harness.isAuthenticated);
  const [cusos, setCusos] = useState<CusoProjectSummary[]>([]);
  const [projectId, setProjectId] = useState<string | null>(
    initialUrl ? null : (harness.activeProjectId ?? null),
  );
  const [overview, setOverview] = useState<OnboardingOverview | null>(null);
  const [launchAcknowledged, setLaunchAcknowledged] = useState(false);
  const [loading, setLoading] = useState(harness.isAuthenticated);
  const [error, setError] = useState<string | null>(null);

  const refreshOverview = useCallback(
    async (targetId?: string): Promise<OnboardingOverview | null> => {
      const id = targetId ?? projectId;
      if (!id) return null;
      try {
        const res = await harness.client.callTool<OnboardingOverview>(
          "cuso_get_status",
          { projectId: id, section: "overview" },
        );
        if (res.data) {
          setOverview(res.data);
          return res.data;
        }
        return null;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    [harness, projectId],
  );

  // Hydrate only on sign-in: picking or hiring a Cuso changes projectId and must not sync again.
  const readProjectId = useEffectEvent(() => projectId);
  const loadOverview = useEffectEvent((id: string) => refreshOverview(id));

  // Initial server state hydration
  useEffect(() => {
    if (!authenticated) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    const startProjectId = readProjectId();
    const hydrate = async () => {
      setLoading(true);
      setError(null);
      try {
        const list = await harness.syncProjects();
        if (cancelled) return;
        setCusos(list);
        if (initialUrl) {
          setProjectId(null);
          setOverview(null);
          return;
        }
        // syncProjects() picks the active project when none was saved, so read it after the await.
        const activeId = startProjectId ?? harness.activeProjectId ?? null;
        if (activeId) {
          setProjectId(activeId);
          await loadOverview(activeId);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [authenticated, harness, initialUrl]);

  useInput((char, key) => {
    if (key.ctrl && char === "c") {
      exit();
    }
  });

  const step: WizardStep = deriveWizardStep({
    authenticated,
    cusos,
    overview,
    launchAcknowledged,
  });

  // Notify parent or exit cleanly when onboarding reaches "done"
  useEffect(() => {
    if (step === "done" && !loading) {
      if (onComplete) {
        onComplete(overview);
      } else {
        exit();
      }
    }
  }, [step, loading, onComplete, overview, exit]);

  const activeStepNum = stepNumberForWizardStep(step);
  const brandHeader = overview?.businessName
    ? `${overview.businessName}${overview.websiteUrl ? ` · ${overview.websiteUrl}` : ""}`
    : "Setup";

  return (
    <Box flexDirection="column" paddingX={1} paddingY={1}>
      {/* Compact Stepper Chrome */}
      <Box
        borderStyle="round"
        borderColor={IRIS}
        paddingX={1}
        justifyContent="space-between"
        marginBottom={1}
      >
        <Box gap={1}>
          <Text bold color={IRIS}>
            CMO.XYZ
          </Text>
          <Text dimColor>·</Text>
          <Text bold>{brandHeader}</Text>
        </Box>
        <Box gap={1}>
          {STEPPER_LABELS.map((label, idx) => {
            const num = idx + 1;
            const current = num === activeStepNum;
            const done = activeStepNum > num;
            return (
              <Text
                key={label}
                bold={current}
                color={current ? IRIS : done ? "green" : undefined}
                dimColor={!current && !done}
              >
                {current ? `[${label}]` : label}
              </Text>
            );
          })}
        </Box>
      </Box>

      {error ? (
        <Box marginBottom={1}>
          <Text color="red">Error: {error}</Text>
        </Box>
      ) : null}

      {loading ? (
        <Text dimColor>Syncing onboarding state with CMO.XYZ...</Text>
      ) : step === "auth" || step === "hire" ? (
        <AuthHireStep
          harness={harness}
          authenticated={authenticated}
          cusos={cusos}
          initialUrl={initialUrl}
          initialBrandName={initialBrandName}
          openUrl={openUrl}
          noOpen={noOpen}
          onAuthUpdated={(nextCusos) => {
            setAuthenticated(true);
            setCusos(nextCusos);
          }}
          onHiredOrSelected={(nextId, _name) => {
            setProjectId(nextId);
            void refreshOverview(nextId);
          }}
        />
      ) : step === "research" && projectId && overview ? (
        <ResearchStep
          harness={harness}
          projectId={projectId}
          overview={overview}
          onRefresh={() => refreshOverview(projectId)}
        />
      ) : step === "brand" && projectId && overview ? (
        <BrandStep
          harness={harness}
          projectId={projectId}
          overview={overview}
          onRefresh={() => refreshOverview(projectId)}
        />
      ) : (step === "planning" || step === "strategy") &&
        projectId &&
        overview ? (
        <StrategyStep
          harness={harness}
          projectId={projectId}
          overview={overview}
          waitingForPlan={step === "planning"}
          openUrl={openUrl}
          noOpen={noOpen}
          onRefresh={() => refreshOverview(projectId)}
        />
      ) : step === "subscribe" && projectId ? (
        <SubscribeStep
          harness={harness}
          projectId={projectId}
          openUrl={openUrl}
          noOpen={noOpen}
          onRefresh={() => refreshOverview(projectId)}
        />
      ) : step === "launch" && projectId && overview ? (
        <LaunchStep
          harness={harness}
          projectId={projectId}
          cwd={cwd}
          overview={overview}
          initialSelfiePath={initialSelfiePath}
          openUrl={openUrl}
          noOpen={noOpen}
          onRefresh={() => refreshOverview(projectId)}
          onFinish={() => setLaunchAcknowledged(true)}
        />
      ) : (
        <Text color="green" bold>
          Setup complete! Opening Cuso...
        </Text>
      )}
    </Box>
  );
}
