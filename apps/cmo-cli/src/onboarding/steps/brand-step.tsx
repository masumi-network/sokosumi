import { Box, Text, useInput } from "ink";
import { type ReactElement, useCallback, useEffect, useState } from "react";
import type { CmoHarness } from "../../harness/engine.js";
import { IRIS } from "../../tui/theme.js";
import { formatBrandQuickRead } from "../formatters.js";
import type { BrandBrainStatusResponse, OnboardingOverview } from "../state.js";

type BrandMode = "review" | "note_for_no" | "edit_summary" | "request_fix";

const FIX_SECTIONS = [
  "summary",
  "audience",
  "voice",
  "products",
  "offers",
  "competitors",
  "channels",
] as const;

export interface BrandStepProps {
  harness: CmoHarness;
  projectId: string;
  overview: OnboardingOverview;
  onRefresh: () => Promise<OnboardingOverview | null>;
}

export function BrandStep({
  harness,
  projectId,
  overview,
  onRefresh,
}: BrandStepProps): ReactElement {
  const [data, setData] = useState<BrandBrainStatusResponse | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<BrandMode>("review");
  const [inputText, setInputText] = useState("");
  const [fixSectionIdx, setFixSectionIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Loading Brand Brain...");
  const [error, setError] = useState<string | null>(null);

  const loadBrand = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await harness.client.callTool<BrandBrainStatusResponse>(
        "cuso_get_status",
        { projectId, section: "brand_brain" },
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
    void loadBrand();
  }, [loadBrand]);

  const questions = data?.brandBrain?.questions ?? [];
  const unanswered = questions.filter((q) => !q.answer);
  const currentQuestion = unanswered[0] ?? null;

  const answerQuestion = async (
    answer: "yes" | "no" | "unsure",
    note?: string,
  ) => {
    if (!currentQuestion || busy) return;
    setBusy(true);
    setError(null);
    setStatus("Saving your answer...");
    try {
      await harness.client.callTool("cuso_brand_update", {
        projectId,
        action: "answer_question",
        questionId: currentQuestion.id,
        answer,
        ...(note?.trim() ? { note: note.trim() } : {}),
      });
      setMode("review");
      setInputText("");
      await loadBrand();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
      setStatus("");
    }
  };

  const confirmAndRequestStrategy = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!overview.brandBrainConfirmed && !data?.confirmedAt) {
        setStatus("Confirming Brand Brain...");
        await harness.client.callTool("cuso_brand_update", {
          projectId,
          action: "confirm",
        });
      }
      setStatus("Asking Cuso to write your 4-week marketing strategy...");
      await harness.client.callTool("cuso_strategy_request", { projectId });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
      setStatus("");
    }
  };

  const saveSummaryEdit = async (summary: string) => {
    if (!summary.trim() || busy) return;
    setBusy(true);
    setError(null);
    setStatus("Updating Brand Brain summary...");
    try {
      await harness.client.callTool("cuso_brand_update", {
        projectId,
        action: "update_copy",
        summary: summary.trim(),
      });
      setMode("review");
      setInputText("");
      await loadBrand();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
      setStatus("");
    }
  };

  const submitSectionFix = async (note: string) => {
    if (!note.trim() || busy) return;
    setBusy(true);
    setError(null);
    const section = FIX_SECTIONS[fixSectionIdx] ?? "summary";
    setStatus(`Asking Cuso to fix ${section}...`);
    try {
      await harness.client.callTool("cuso_brand_update", {
        projectId,
        action: "request_fix",
        section,
        note: note.trim(),
      });
      setMode("review");
      setInputText("");
      await loadBrand();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
      setStatus("");
    }
  };

  useInput((char, key) => {
    if (busy) return;

    if (mode !== "review") {
      if (key.escape) {
        setMode("review");
        setInputText("");
        return;
      }
      if (mode === "request_fix" && key.tab) {
        setFixSectionIdx((i) => (i + 1) % FIX_SECTIONS.length);
        return;
      }
      if (key.return) {
        if (mode === "note_for_no") {
          void answerQuestion("no", inputText);
        } else if (mode === "edit_summary") {
          void saveSummaryEdit(inputText);
        } else if (mode === "request_fix") {
          void submitSectionFix(inputText);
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

    if (key.tab) {
      setExpanded((e) => !e);
      return;
    }
    if (currentQuestion) {
      if (char === "y" || char === "Y") {
        void answerQuestion("yes");
        return;
      }
      if (char === "n" || char === "N") {
        setMode("note_for_no");
        setInputText("");
        return;
      }
      if (char === "s" || char === "S") {
        void answerQuestion("unsure");
        return;
      }
    }
    if (char === "e" || char === "E") {
      setMode("edit_summary");
      setInputText(data?.brandBrain?.summary ?? "");
      return;
    }
    if (char === "f" || char === "F") {
      setMode("request_fix");
      setInputText("");
      return;
    }
    if (key.return) {
      void confirmAndRequestStrategy();
    }
  });

  const quickLines = formatBrandQuickRead(data?.brandBrain, expanded);

  return (
    <Box flexDirection="column" gap={1}>
      <Box justifyContent="space-between">
        <Text bold>Brand Brain · Quick Read</Text>
        <Text dimColor>
          {unanswered.length > 0
            ? `${unanswered.length} question${unanswered.length === 1 ? "" : "s"} left`
            : "All questions answered"}
        </Text>
      </Box>

      <Box flexDirection="column">
        {quickLines.map((line, idx) => (
          <Text key={idx}>{line}</Text>
        ))}
      </Box>

      {currentQuestion && mode === "review" ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={IRIS}
          paddingX={1}
          marginTop={1}
        >
          <Text bold color={IRIS}>
            Question ({questions.length - unanswered.length + 1} of{" "}
            {questions.length})
            {currentQuestion.section ? ` · ${currentQuestion.section}` : ""}
          </Text>
          <Text>{currentQuestion.question}</Text>
          <Box marginTop={1} gap={2}>
            <Text>
              <Text bold color={IRIS}>
                [y]
              </Text>{" "}
              Yes
            </Text>
            <Text>
              <Text bold color={IRIS}>
                [n]
              </Text>{" "}
              No (+ note)
            </Text>
            <Text>
              <Text bold color={IRIS}>
                [s]
              </Text>{" "}
              Skip
            </Text>
          </Box>
        </Box>
      ) : null}

      {mode === "note_for_no" ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={IRIS}
          paddingX={1}
        >
          <Text bold color={IRIS}>
            Correction note (optional, Enter to save):
          </Text>
          <Text>
            &gt; {inputText}
            <Text inverse> </Text>
          </Text>
          <Text dimColor>[Enter] Submit · [Esc] Cancel</Text>
        </Box>
      ) : null}

      {mode === "edit_summary" ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={IRIS}
          paddingX={1}
        >
          <Text bold color={IRIS}>
            Edit Brand Summary:
          </Text>
          <Text>
            &gt; {inputText}
            <Text inverse> </Text>
          </Text>
          <Text dimColor>[Enter] Save · [Esc] Cancel</Text>
        </Box>
      ) : null}

      {mode === "request_fix" ? (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor={IRIS}
          paddingX={1}
        >
          <Text bold color={IRIS}>
            Request fix · Section: [{FIX_SECTIONS[fixSectionIdx]}] (Tab to
            switch)
          </Text>
          <Text>
            Note: {inputText}
            <Text inverse> </Text>
          </Text>
          <Text dimColor>
            [Tab] Switch section · [Enter] Send · [Esc] Cancel
          </Text>
        </Box>
      ) : null}

      {status ? <Text color={IRIS}>{status}</Text> : null}
      {error ? <Text color="red">{error}</Text> : null}

      {mode === "review" ? (
        <Box marginTop={1}>
          <Text dimColor>
            [Enter] Confirm &amp; write strategy · [Tab]{" "}
            {expanded ? "Compact view" : "Full Brand Brain"} · [e] Edit summary
            · [f] Fix section
          </Text>
        </Box>
      ) : null}
    </Box>
  );
}
