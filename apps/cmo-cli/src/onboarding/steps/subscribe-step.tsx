import { Box, Text, useInput } from "ink";
import { type ReactElement, useCallback, useEffect, useState } from "react";
import type { CmoHarness } from "../../harness/engine.js";
import { formatPlanRow } from "../formatters.js";
import type { OnboardingOverview, PlanCatalogEntry } from "../state.js";

const IRIS = "#FF51FF";
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export interface SubscribeStepProps {
  harness: CmoHarness;
  projectId: string;
  openUrl?: (url: string) => void;
  noOpen?: boolean;
  onRefresh: () => Promise<OnboardingOverview | null>;
}

export function SubscribeStep({
  harness,
  projectId,
  openUrl,
  noOpen,
  onRefresh,
}: SubscribeStepProps): ReactElement {
  const [interval, setIntervalMode] = useState<"month" | "year">("month");
  const [plans, setPlans] = useState<PlanCatalogEntry[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [waitingPayment, setWaitingPayment] = useState(false);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [spinnerIdx, setSpinnerIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!waitingPayment && !busy) return;
    const t = setInterval(() => {
      setSpinnerIdx((i) => (i + 1) % SPINNER.length);
    }, 90);
    return () => clearInterval(t);
  }, [waitingPayment, busy]);

  const loadPlans = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await harness.client.callTool<{
        plans?: PlanCatalogEntry[];
      }>("cuso_plans", { billingInterval: interval });
      const list = res.data?.plans ?? [];
      setPlans(list);
      setSelectedIdx((idx) => Math.min(idx, Math.max(0, list.length - 1)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [harness, interval]);

  useEffect(() => {
    void loadPlans();
  }, [loadPlans]);

  // Wait loop after opening Polar checkout
  useEffect(() => {
    if (!waitingPayment) return;
    let cancelled = false;
    const controller = new AbortController();

    const loop = async () => {
      while (!cancelled) {
        try {
          const waitRes = await harness.client.callTool<{
            reached?: boolean;
          }>(
            "cuso_wait",
            {
              projectId,
              target: "subscription",
              timeoutSeconds: 18,
            },
            { signal: controller.signal },
          );
          if (cancelled) return;
          if (waitRes.data?.reached) {
            await onRefresh();
            return;
          }
          const next = await onRefresh();
          if (
            next &&
            (next.subscriptionActive ||
              next.billing?.status === "active" ||
              next.billing?.hasTesterCredits)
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
  }, [waitingPayment, harness, onRefresh, projectId]);

  const startCheckout = async () => {
    if (busy || waitingPayment) return;
    const chosen = plans[selectedIdx];
    setBusy(true);
    setError(null);
    try {
      const res = await harness.client.callTool<{ checkoutUrl?: string }>(
        "cuso_get_checkout_link",
        {
          projectId,
          billingInterval: interval,
          ...(chosen?.tier ? { planTier: chosen.tier } : {}),
        },
      );
      const url = res.data?.checkoutUrl;
      if (!url) {
        throw new Error("Could not create a Polar checkout link.");
      }
      setCheckoutUrl(url);
      if (!noOpen) openUrl?.(url);
      setWaitingPayment(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  useInput((char, key) => {
    if (busy) return;
    if (waitingPayment) {
      if (key.escape) {
        setWaitingPayment(false);
        return;
      }
      if ((char === "o" || char === "O") && checkoutUrl && !noOpen) {
        openUrl?.(checkoutUrl);
      }
      return;
    }

    if (key.upArrow) {
      setSelectedIdx((i) => Math.max(0, i - 1));
      return;
    }
    if (key.downArrow) {
      setSelectedIdx((i) => Math.min(Math.max(0, plans.length - 1), i + 1));
      return;
    }
    if (char === "m" || char === "M") {
      setIntervalMode("month");
      return;
    }
    if (char === "y" || char === "Y") {
      setIntervalMode("year");
      return;
    }
    if (key.return) {
      void startCheckout();
    }
  });

  return (
    <Box flexDirection="column" gap={1}>
      <Box justifyContent="space-between">
        <Text bold>Choose a CMO.XYZ plan</Text>
        <Text>
          Billing:{" "}
          <Text
            bold={interval === "month"}
            color={interval === "month" ? IRIS : undefined}
          >
            {interval === "month" ? "[Monthly]" : "Monthly"}
          </Text>{" "}
          /{" "}
          <Text
            bold={interval === "year"}
            color={interval === "year" ? IRIS : undefined}
          >
            {interval === "year" ? "[Yearly]" : "Yearly"}
          </Text>
        </Text>
      </Box>

      {waitingPayment ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={IRIS}
          paddingX={1}
          gap={1}
        >
          <Box gap={1}>
            <Text color={IRIS}>{SPINNER[spinnerIdx]}</Text>
            <Text bold>Waiting for Polar checkout confirmation...</Text>
          </Box>
          {checkoutUrl ? (
            <Text dimColor>
              {noOpen ? "Open this checkout URL: " : "Checkout URL: "}
              <Text color={IRIS}>{checkoutUrl}</Text>
            </Text>
          ) : null}
          <Text dimColor>
            {noOpen
              ? "[Esc] Back to plans"
              : "[o] Re-open checkout · [Esc] Back to plans"}
          </Text>
        </Box>
      ) : (
        <Box flexDirection="column">
          {plans.length === 0 ? (
            <Text dimColor>
              {busy
                ? "Loading plans..."
                : "Press Enter to open Polar checkout."}
            </Text>
          ) : (
            plans.map((plan, idx) => {
              const selected = idx === selectedIdx;
              return (
                <Text
                  key={`${plan.tier}-${plan.interval}`}
                  color={selected ? IRIS : undefined}
                  bold={selected}
                >
                  {selected ? "> " : "  "}
                  {formatPlanRow(plan)}
                </Text>
              );
            })
          )}
        </Box>
      )}

      {error ? <Text color="red">{error}</Text> : null}

      {!waitingPayment ? (
        <Box marginTop={1}>
          <Text dimColor>
            [Up/Down] Select · [m/y] Monthly/Yearly · [Enter] Open Polar
            checkout
          </Text>
        </Box>
      ) : null}
    </Box>
  );
}
