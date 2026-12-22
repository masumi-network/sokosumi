import { Box, Text, useInput } from "ink";
import { type ReactElement, useCallback, useEffect, useState } from "react";
import type { CmoHarness } from "../../harness/engine.js";
import { IRIS, SPINNER_FRAMES } from "../../tui/theme.js";
import { formatStrategySlide, STRATEGY_SLIDE_TITLES } from "../formatters.js";
import type { OnboardingOverview, StrategyStatusResponse } from "../state.js";

type StrategyMode =
  | "deck"
  | "questions"
  | "question_no_note"
  | "revise"
  | "ads_budget"
  | "confirm_approve"
  | "waiting_browser_approve";

interface StrategyStepProps {
  harness: CmoHarness;
  projectId: string;
  overview: OnboardingOverview;
  waitingForPlan: boolean;
  openUrl?: (url: string) => void;
  noOpen?: boolean;
  onRefresh: () => Promise<OnboardingOverview | null>;
}

export function StrategyStep({
  harness,
  projectId,
  overview,
  waitingForPlan,
  openUrl,
  noOpen,
  onRefresh,
}: StrategyStepProps): ReactElement {
  const [spinnerIdx, setSpinnerIdx] = useState(0);
  const [waitMsg, setWaitMsg] = useState(
    overview.activity?.label ?? "Writing your 4-week marketing strategy...",
  );
  const [data, setData] = useState<StrategyStatusResponse | null>(null);
  const [slideIdx, setSlideIdx] = useState(0);
  const [mode, setMode] = useState<StrategyMode>("deck");
  const [inputText, setInputText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [approvalUrl, setApprovalUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!waitingForPlan && mode !== "waiting_browser_approve" && !busy) return;
    const t = setInterval(() => {
      setSpinnerIdx((i) => (i + 1) % SPINNER_FRAMES.length);
    }, 90);
    return () => clearInterval(t);
  }, [waitingForPlan, mode, busy]);

  // Wait loop while Cuso is writing/revising the strategy
  useEffect(() => {
    if (!waitingForPlan) return;
    let cancelled = false;
    const controller = new AbortController();

    const loop = async () => {
      while (!cancelled) {
        try {
          await harness.client.callTool(
            "cuso_wait",
            {
              projectId,
              target: "strategy",
              timeoutSeconds: 18,
            },
            {
              signal: controller.signal,
              onProgress: (ev) => {
                if (ev.message && !cancelled) setWaitMsg(ev.message);
              },
            },
          );
          if (cancelled) return;
          const next = await onRefresh();
          if (!next || next.stage !== "planning") return;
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
  }, [waitingForPlan, harness, onRefresh, projectId]);

  const loadStrategy = useCallback(async () => {
    setBusy(true);
    setError(null);
    setStatus("Loading strategy deck...");
    try {
      const res = await harness.client.callTool<StrategyStatusResponse>(
        "cuso_get_status",
        { projectId, section: "strategy" },
      );
      setData(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setStatus("");
    }
  }, [harness, projectId]);

  useEffect(() => {
    if (!waitingForPlan) {
      void loadStrategy();
    }
  }, [waitingForPlan, loadStrategy]);

  // Poll while waiting for browser approval fallback (non-first-party environments)
  useEffect(() => {
    if (mode !== "waiting_browser_approve") return;
    let cancelled = false;
    const poll = async () => {
      while (!cancelled) {
        await new Promise((r) => setTimeout(r, 2_500));
        if (cancelled) return;
        const next = await onRefresh();
        if (next?.hasApprovedStrategy) return;
      }
    };
    void poll();
    return () => {
      cancelled = true;
    };
  }, [mode, onRefresh]);

  const questions = data?.strategy?.questions ?? [];
  const unanswered = questions.filter((q) => !q.answer);
  const currentQuestion = unanswered[0] ?? null;

  const answerStrategyQuestion = async (
    answer: "yes" | "no" | "unsure",
    note?: string,
  ) => {
    if (!currentQuestion || busy) return;
    const isLast = unanswered.length <= 1;
    setBusy(true);
    setError(null);
    setStatus(
      isLast ? "Applying your answers to the strategy..." : "Saving answer...",
    );
    try {
      await harness.client.callTool("cuso_strategy_answer_question", {
        projectId,
        ...(data?.currentVersion?.id
          ? { strategyId: data.currentVersion.id }
          : {}),
        questionId: currentQuestion.id,
        answer,
        ...(note?.trim() ? { note: note.trim() } : {}),
        applyChanges: isLast,
      });
      setInputText("");
      if (isLast) {
        setMode("deck");
        await onRefresh();
      } else {
        setMode("questions");
        await loadStrategy();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
      setStatus("");
    }
  };

  const submitRevise = async (note: string) => {
    if (!note.trim() || busy) return;
    setBusy(true);
    setError(null);
    setStatus("Asking Cuso to revise the strategy...");
    try {
      await harness.client.callTool("cuso_strategy_request", {
        projectId,
        note: note.trim(),
      });
      setMode("deck");
      setInputText("");
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
      setStatus("");
    }
  };

  const submitAdsBudget = async (raw: string) => {
    if (busy) return;
    const cleaned = raw.trim().replace(/[$,]/g, "");
    const parts = cleaned.split(/\s+/).filter(Boolean);
    const amount = Number(parts[0] ?? "0");
    const currency = (parts[1] ?? "USD").toUpperCase();
    if (
      !Number.isFinite(amount) ||
      amount < 0 ||
      !/^[A-Z]{3}$/.test(currency)
    ) {
      setError(
        "Enter a monthly number (e.g. `0` for organic only, or `500 USD`).",
      );
      return;
    }
    if (currency !== "USD") {
      setError(
        "The managed ad budget is in US dollars. Enter the amount in USD (e.g. `500`).",
      );
      return;
    }
    setBusy(true);
    setError(null);
    setStatus(
      amount === 0
        ? "Setting organic-only ($0/mo ad budget)..."
        : `Setting monthly ad budget to ${currency} ${amount}...`,
    );
    try {
      await harness.client.callTool("cuso_ads_budget", {
        projectId,
        monthly: amount,
        currency,
      });
      setMode("deck");
      setInputText("");
      await onRefresh();
      await loadStrategy();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
      setStatus("");
    }
  };

  const approveStrategy = async () => {
    const strategyId = data?.currentVersion?.id;
    if (!strategyId || busy) return;
    setBusy(true);
    setError(null);
    setStatus("Approving strategy...");
    try {
      const res = await harness.client.callTool<{
        status?: "approved" | "approval_required";
        approvalUrl?: string;
      }>("cuso_strategy_approve", {
        projectId,
        strategyId,
        confirmDirect: true,
      });
      if (res.data?.status === "approved") {
        setMode("deck");
        await onRefresh();
        return;
      }
      if (res.data?.approvalUrl) {
        setApprovalUrl(res.data.approvalUrl);
        if (!noOpen) openUrl?.(res.data.approvalUrl);
        setMode("waiting_browser_approve");
        setBusy(false);
        setStatus("");
        return;
      }
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setMode("deck");
      setBusy(false);
      setStatus("");
    }
  };

  useInput((char, key) => {
    if (waitingForPlan || busy) return;

    if (mode === "waiting_browser_approve") {
      if (key.escape) setMode("deck");
      return;
    }

    if (mode === "confirm_approve") {
      if (char === "y" || char === "Y" || key.return) {
        void approveStrategy();
        return;
      }
      if (char === "n" || char === "N" || key.escape) {
        setMode("deck");
      }
      return;
    }

    if (
      mode === "question_no_note" ||
      mode === "revise" ||
      mode === "ads_budget"
    ) {
      if (key.escape) {
        setMode(mode === "question_no_note" ? "questions" : "deck");
        setInputText("");
        return;
      }
      if (key.return) {
        if (mode === "question_no_note") {
          void answerStrategyQuestion("no", inputText);
        } else if (mode === "revise") {
          void submitRevise(inputText);
        } else if (mode === "ads_budget") {
          void submitAdsBudget(inputText);
        }
        return;
      }
      if (key.backspace || key.delete) {
        setInputText((prev) => prev.slice(0, -1));
        return;
      }
      if (!key.ctrl && !key.meta && char) {
        setInputText((prev) => prev + char);
      }
      return;
    }

    if (mode === "questions") {
      if (key.escape || !currentQuestion) {
        setMode("deck");
        return;
      }
      if (char === "y" || char === "Y") {
        void answerStrategyQuestion("yes");
        return;
      }
      if (char === "n" || char === "N") {
        setMode("question_no_note");
        setInputText("");
        return;
      }
      if (char === "s" || char === "S") {
        void answerStrategyQuestion("unsure");
      }
      return;
    }

    // Main 6-slide deck navigation
    if (key.leftArrow) {
      setSlideIdx((i) => Math.max(0, i - 1));
      return;
    }
    if (key.rightArrow) {
      setSlideIdx((i) => Math.min(5, i + 1));
      return;
    }
    if (char >= "1" && char <= "6") {
      setSlideIdx(Number(char) - 1);
      return;
    }
    if ((char === "q" || char === "Q") && currentQuestion) {
      setMode("questions");
      return;
    }
    if (char === "b" || char === "B") {
      setMode("ads_budget");
      const existing = data?.strategy?.ads?.monthlyBudget;
      setInputText(typeof existing === "number" ? String(existing) : "0");
      return;
    }
    if (char === "r" || char === "R") {
      setMode("revise");
      setInputText("");
      return;
    }
    if (char === "a" || char === "A") {
      if (data?.viewerCanApprove === false) {
        setError(
          "Only workspace owners and admins can approve a marketing strategy.",
        );
        return;
      }
      setError(null);
      setMode("confirm_approve");
    }
  });

  if (waitingForPlan) {
    return (
      <Box flexDirection="column" gap={1}>
        <Box gap={1}>
          <Text color={IRIS}>{SPINNER_FRAMES[spinnerIdx]}</Text>
          <Text bold>Writing your 4-week marketing strategy...</Text>
        </Box>
        <Box paddingLeft={2}>
          <Text dimColor>{waitMsg}</Text>
        </Box>
        {error ? <Text color="red">{error}</Text> : null}
        <Text dimColor>
          Ctrl+C anytime (resume right here later with `cmo init`)
        </Text>
      </Box>
    );
  }

  const slide = formatStrategySlide(slideIdx, data?.strategy);

  return (
    <Box flexDirection="column" gap={1}>
      {/* Slide Tabs */}
      <Box flexWrap="wrap" gap={2}>
        {STRATEGY_SLIDE_TITLES.map((label, idx) => (
          <Text
            key={label}
            bold={idx === slideIdx}
            color={idx === slideIdx ? IRIS : undefined}
            dimColor={idx !== slideIdx}
          >
            {idx === slideIdx ? `[${label}]` : label}
          </Text>
        ))}
      </Box>

      {/* Active Slide Body */}
      <Box
        flexDirection="column"
        borderStyle="single"
        borderColor="gray"
        paddingX={1}
        paddingY={0}
      >
        <Text bold>
          {slide.title} (Slide {slideIdx + 1} of 6)
        </Text>
        <Box flexDirection="column" marginTop={1}>
          {slide.lines.map((line, idx) => (
            <Text key={idx}>{line}</Text>
          ))}
        </Box>
      </Box>

      {/* Mode overlays */}
      {mode === "questions" && currentQuestion ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={IRIS}
          paddingX={1}
        >
          <Text bold color={IRIS}>
            Strategy assumption ({questions.length - unanswered.length + 1} of{" "}
            {questions.length}):
          </Text>
          <Text>{currentQuestion.question}</Text>
          <Text dimColor>
            [y] Yes · [n] No (+ note) · [s] Skip · [Esc] Back
          </Text>
        </Box>
      ) : null}

      {mode === "question_no_note" ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={IRIS}
          paddingX={1}
        >
          <Text bold color={IRIS}>
            What should Cuso change instead? (Enter to save):
          </Text>
          <Text>
            &gt; {inputText}
            <Text inverse> </Text>
          </Text>
          <Text dimColor>[Enter] Submit · [Esc] Cancel</Text>
        </Box>
      ) : null}

      {mode === "ads_budget" ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={IRIS}
          paddingX={1}
        >
          <Text bold color={IRIS}>
            Do you want paid ads? Enter monthly budget (e.g. `0` for organic
            only, or `500 USD`):
          </Text>
          <Text>
            &gt; {inputText}
            <Text inverse> </Text>
          </Text>
          <Text dimColor>[Enter] Save budget · [Esc] Cancel</Text>
        </Box>
      ) : null}

      {mode === "revise" ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={IRIS}
          paddingX={1}
        >
          <Text bold color={IRIS}>
            Tell Cuso how to revise this strategy:
          </Text>
          <Text>
            &gt; {inputText}
            <Text inverse> </Text>
          </Text>
          <Text dimColor>[Enter] Request revision · [Esc] Cancel</Text>
        </Box>
      ) : null}

      {mode === "confirm_approve" ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={IRIS}
          paddingX={1}
        >
          <Text bold color={IRIS}>
            Approve this 4-week strategy and move to plan selection? [y/N]
          </Text>
          <Text dimColor>
            [y / Enter] Approve now · [n / Esc] Keep reviewing
          </Text>
        </Box>
      ) : null}

      {mode === "waiting_browser_approve" && approvalUrl ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={IRIS}
          paddingX={1}
        >
          <Box gap={1}>
            <Text color={IRIS}>{SPINNER_FRAMES[spinnerIdx]}</Text>
            <Text bold>
              Waiting for 1-click confirmation in your browser...
            </Text>
          </Box>
          <Text dimColor>
            Link: <Text color={IRIS}>{approvalUrl}</Text>
          </Text>
          <Text dimColor>[Esc] Cancel waiting</Text>
        </Box>
      ) : null}

      {status ? <Text color={IRIS}>{status}</Text> : null}
      {error ? <Text color="red">{error}</Text> : null}

      {mode === "deck" ? (
        <Box flexDirection="column">
          {unanswered.length > 0 ? (
            <Text color="yellow">
              {unanswered.length} unanswered strategy assumption
              {unanswered.length === 1 ? "" : "s"} — press [q] to review
            </Text>
          ) : null}
          <Text dimColor>
            [Left/Right] Slide · [1-6] Jump ·
            {unanswered.length > 0 ? " [q] Questions ·" : ""} [b] Ad budget ·
            [r] Revise · [a] Approve
          </Text>
        </Box>
      ) : null}
    </Box>
  );
}
