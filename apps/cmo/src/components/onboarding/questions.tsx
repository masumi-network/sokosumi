"use client";

import { useState, useTransition } from "react";

import type { SkipSubscription, StartTopUp } from "../top-up";
import { Refusal } from "./refusal";

export type Answer = "yes" | "no" | "unsure";
type AnswerSaver = (
  questionId: string,
  answer: Answer,
  note?: string,
) => Promise<void>;
type Picked = { answer: Answer; note?: string };

/**
 * Answers show the moment they are tapped; the save follows. A failed save
 * takes the tap back. Next.js runs server actions one at a time, so a plan
 * requested right after a tap still reads every answer.
 */
export function useAnswers<
  Q extends { id: string; answer?: Answer; note?: string },
>(questions: Q[], onAnswer: AnswerSaver): [Q[], AnswerSaver] {
  const [picks, setPicks] = useState<Record<string, Picked>>({});
  const shown = questions.map((question) => {
    const pick = picks[question.id];
    return pick
      ? { ...question, answer: pick.answer, note: pick.note }
      : question;
  });
  const save: AnswerSaver = async (questionId, answer, note) => {
    const pick: Picked = { answer, note };
    const settle = () =>
      setPicks((current) => {
        if (current[questionId] !== pick) return current;
        const { [questionId]: _settled, ...rest } = current;
        return rest;
      });
    setPicks((current) => ({ ...current, [questionId]: pick }));
    try {
      await onAnswer(questionId, answer, note);
    } finally {
      settle();
    }
  };
  return [shown, save];
}

/** How long a tapped answer stays down before the next question opens. */
export const PRESS_MS = 250;

const ANSWERS: { value: Answer; label: string }[] = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
  { value: "unsure", label: "Not sure" },
];

/**
 * Cuso's questions, one at a time: where the founder is in them, the topic,
 * the question, and Yes, No or Not sure. A tap answers at once; details are
 * optional and go with the next tap.
 */
interface QuestionCardProps {
  topic: string;
  question: { question: string; answer?: Answer; note?: string };
  index: number;
  /** Whether each question has an answer, for the progress segments. */
  answered: boolean[];
  /** Every question in the set: the card keeps the tallest one's height, so it does not jump between questions. */
  sizeTo?: string[];
  onAnswer: (answer: Answer, note?: string) => Promise<void>;
  onSkip?: () => void;
}

export function QuestionCard({
  topic,
  question,
  index,
  answered,
  sizeTo = [],
  onAnswer,
  onSkip,
}: QuestionCardProps) {
  const [adding, setAdding] = useState(false);
  const [details, setDetails] = useState(question.note ?? "");
  const [failed, setFailed] = useState(false);
  // The tapped answer stays pressed down for a beat, then the next question
  // opens: the tap is seen before the card changes.
  const [down, setDown] = useState<Answer | null>(null);
  const save = (answer: Answer) => {
    if (down) return;
    setFailed(false);
    setDown(answer);
    setTimeout(() => {
      const note =
        adding || answer === question.answer
          ? details.trim() || undefined
          : undefined;
      onAnswer(answer, note)
        .catch(() => setFailed(true))
        .finally(() => setDown(null));
    }, PRESS_MS);
  };

  return (
    <section className="ob-question card" aria-label="Quick read">
      <div className="ob-question-head">
        <span className="ob-question-title">Quick read</span>
        <span className="ob-question-count num">
          {index + 1} of {answered.length}
        </span>
      </div>
      <ol className="ob-progress" aria-hidden="true">
        {answered.map((done, at) => (
          <li
            // The questions are fixed for the read; their place is the key.
            key={at}
            className={at === index ? "now" : done ? "done" : "next"}
          />
        ))}
      </ol>
      <p className="ob-question-topic">{topic}</p>
      <div className="ob-question-stack">
        <p className="ob-question-text">{question.question}</p>
        {sizeTo.map((text, at) => (
          <span
            // Fixed for the read, like the progress segments.
            key={at}
            className="ob-question-text ob-question-ghost"
            // Drawn from the attribute: holds the height, but is no text to
            // read, find or select.
            data-text={text}
            aria-hidden="true"
          />
        ))}
      </div>
      <div className="ob-answers" role="group" aria-label="Your answer">
        {ANSWERS.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            className={
              down === value
                ? "button button-secondary button-down"
                : "button button-secondary"
            }
            aria-pressed={down ? down === value : question.answer === value}
            onClick={() => save(value)}
          >
            {label}
          </button>
        ))}
      </div>
      {adding ? (
        <input
          className="ob-question-details"
          value={details}
          onChange={(event) => setDetails(event.target.value)}
          placeholder="Add details, then pick your answer"
          maxLength={400}
          aria-label="More details"
          autoFocus
        />
      ) : question.note ? (
        <p className="ob-question-said">{question.note}</p>
      ) : null}
      {failed ? (
        <p className="alert" role="alert">
          That didn't save. Try again.
        </p>
      ) : null}
      <div className="ob-question-more">
        {adding ? null : (
          <button
            type="button"
            className="button button-ghost button-small"
            onClick={() => setAdding(true)}
          >
            Add more details
          </button>
        )}
        {onSkip ? (
          <button
            type="button"
            className="button button-ghost button-small"
            onClick={onSkip}
          >
            Skip for now
          </button>
        ) : null}
      </div>
    </section>
  );
}

interface RetryButtonProps {
  onRetry: () => Promise<string | null>;
  /** The top-up checkout, or null when this Cuso may not top up. */
  topUp: StartTopUp | null;
  /** The plan checkout, set when Cuso is paused without a CMO plan. */
  subscribe?: StartTopUp | null;
  /** Continues without a subscription, for a tester Core allows it. */
  skip?: SkipSubscription | null;
}

/** Starts the work again; a refusal (such as no credits) comes back as text. */
export function RetryButton({
  onRetry,
  topUp,
  subscribe = null,
  skip = null,
}: RetryButtonProps) {
  const [pending, startTransition] = useTransition();
  const [refusal, setRefusal] = useState<string | null>(null);
  return (
    <div className="ob-retry">
      <button
        type="button"
        className="button button-secondary"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setRefusal(await onRetry());
          })
        }
      >
        {pending ? "Starting…" : "Try again"}
      </button>
      {refusal ? (
        <Refusal
          text={refusal}
          topUp={topUp}
          subscribe={subscribe}
          skip={skip}
        />
      ) : null}
    </div>
  );
}
