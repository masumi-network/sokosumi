"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { ArrowRight } from "lucide-react";
import { useState } from "react";
import { AGENT_NAME } from "../../lib/agent";
import {
  BRAND_SECTIONS,
  brandProfile,
  sourceHost,
} from "../../lib/brand-sections";
import type { CusoMessage } from "../../lib/chat-messages";
import { hostOf } from "../brand-profile";
import { CusoAvatar } from "../cuso";
import { SubmitButton } from "../submit-button";
import type { SkipSubscription, StartTopUp } from "../top-up";
import { brandTiles, tileSource } from "./brand-step";
import {
  Checklist,
  RESEARCH_PHASES,
  SkeletonTile,
  useElapsed,
  workChecklist,
  workNow,
} from "./checklist";
import { CusoScene } from "./cuso-scene";
import {
  type Answer,
  QuestionCard,
  RetryButton,
  useAnswers,
} from "./questions";
import { Refusal } from "./refusal";
import type { SitePhase } from "./step";

/** Found items (or skeletons for sections to come) shown at most. */
const MAX_FOUND = 3;

interface SiteStepProps {
  overview: CmoOverview;
  messages: CusoMessage[];
  /** Where the read stands, from `onboardingStep`. */
  phase: SitePhase;
  /** Where "next" leads once Site is done. */
  next: "brand" | "plan";
  /** Everything is asked and answered, or skipped, and the read is done. */
  finished: boolean;
  /** The founder left the questions for later. */
  skipped: boolean;
  onAnswer: (
    questionId: string,
    answer: Answer,
    note?: string,
  ) => Promise<void>;
  onSkip: () => Promise<void>;
  /** "See your brand" or "Write my plan": on to the next step. */
  onContinue: () => void;
  onRetry: () => Promise<string | null>;
  onReply: (text: string) => Promise<void>;
  /** The top-up checkout; left out or null when this Cuso may not top up. */
  topUp?: StartTopUp | null;
  /** The plan checkout, set when Cuso is paused without a CMO plan. */
  subscribe?: StartTopUp | null;
  /** Continues without a subscription, for a tester Core allows it. */
  skip?: SkipSubscription | null;
}

/**
 * Cuso reading the founder's site, live. While he reads, his yes/no questions
 * arrive on the right, one at a time; once they are done, so is the step.
 */
export function SiteStep({
  overview,
  messages,
  phase,
  next,
  finished,
  skipped,
  onAnswer,
  onSkip,
  onContinue,
  onRetry,
  onReply,
  topUp = null,
  subscribe = null,
  skip = null,
}: SiteStepProps) {
  const brain = overview.brandBrain;
  const work = overview.work?.kind === "research" ? overview.work : null;
  const site = hostOf(overview.websiteUrl);
  // Cuso may stop to ask the founder something before he saves a Brand Brain.
  const stopped =
    phase === "failed" &&
    overview.learning !== "failed" &&
    work?.status !== "failed";
  const asked = stopped
    ? [...messages].reverse().find((message) => message.fromCuso)
    : undefined;
  const failed = phase === "failed" && !asked;
  const running = phase === "reading" && !finished;
  const noCredits = failed && overview.billing.availableCredits <= 0;

  const [questions, answer] = useAnswers(brain?.questions ?? [], onAnswer);
  const answered = questions.map((question) => question.answer !== undefined);
  const firstOpen = answered.indexOf(false);
  // The question the founder is on, by id: the list can change while Cuso
  // still reads, and a place in it would then show a question twice.
  // "Change answers" starts again.
  const [at, setAt] = useState<string | null>(null);
  const atIndex = questions.findIndex((question) => question.id === at);
  // Skipping shows its result at once; the cookie write takes a moment.
  const [skipping, setSkipping] = useState(false);
  const asking =
    !skipping && (atIndex !== -1 || (firstOpen !== -1 && !skipped));
  const index = atIndex !== -1 ? atIndex : Math.max(firstOpen, 0);
  const question = questions[index];

  const title = failed
    ? "The read stopped."
    : asked
      ? "I have a question."
      : running
        ? questions.length > 0
          ? `Reading ${site}. Answer a few while you wait.`
          : `Reading ${site}.`
        : finished
          ? `I read ${site}.`
          : `I read ${site}. Answer a few before I show you.`;

  const found = work
    ? {
        saved: work.sectionsSaved,
        total: work.sectionsTotal,
        sections: work.sections,
      }
    : null;
  // Every section is saved and Cuso is writing the summary and his questions
  // from them: the slowest quiet stretch of the read. Holds the section count.
  const composing =
    running && !brain && found && found.saved >= found.total
      ? found.total
      : null;
  const rivals =
    (brain?.competitors.length ?? 0) + (brain?.alternatives?.length ?? 0);
  // Once any Brand Brain section is saved, writing has definitely started
  // (even if more than 60 tool calls ran or a retry resumed saved sections).
  const brainStarted = Boolean(found && found.saved > 0);
  const checklist = workChecklist(
    work?.steps ?? [],
    RESEARCH_PHASES,
    running,
  ).map((item, at, items) => ({
    ...item,
    // The count, once the data gives one.
    label:
      at === 1 && rivals > 0
        ? `Comparing ${rivals} ${rivals === 1 ? "competitor" : "competitors"}`
        : item.label,
    state:
      brain && !running
        ? ("done" as const)
        : brainStarted
          ? at === items.length - 1
            ? running
              ? ("working" as const)
              : ("next" as const)
            : ("done" as const)
          : item.state,
  }));
  const elapsed = useElapsed(work?.startedAt, running);

  return (
    <section className="ob-site">
      <div className="ob-lead">
        {failed || asked ? (
          <CusoAvatar pose="needs-you" size={176} />
        ) : (
          <CusoScene
            scene="research"
            now={running ? workNow(work?.steps ?? [], checklist) : null}
          />
        )}
        <p className="muted">
          {running
            ? `${AGENT_NAME} is reading${elapsed ? ` · ${elapsed}` : ""}`
            : `${AGENT_NAME} read your site`}
        </p>
        <h1 className="ob-h1">{title}</h1>
        <Checklist items={checklist} />
      </div>

      {failed ? (
        <div className="ob-says">
          {noCredits ? (
            <Refusal
              text="credits"
              topUp={topUp}
              subscribe={subscribe}
              skip={skip}
            />
          ) : (
            <p className="ob-value">
              {found && found.saved > 0
                ? "Nothing was lost. Try again and I finish your Brand Brain."
                : "Nothing was lost. Try again and I start over."}
            </p>
          )}
          <RetryButton
            onRetry={onRetry}
            topUp={topUp}
            subscribe={subscribe}
            skip={skip}
          />
        </div>
      ) : asked ? (
        <QuestionReply question={asked} onReply={onReply} />
      ) : asking && question ? (
        <QuestionCard
          // A new question starts with a clean card.
          key={question.id}
          topic={BRAND_SECTIONS[question.section].title}
          question={question}
          index={index}
          answered={answered}
          onAnswer={async (value, note) => {
            // The next question shows at once; a failed save comes back to this one.
            setAt(questions[index + 1]?.id ?? null);
            try {
              await answer(question.id, value, note);
            } catch (error) {
              setAt(question.id);
              throw error;
            }
          }}
          onSkip={() => {
            setSkipping(true);
            onSkip()
              .catch(() => {})
              .finally(() => {
                setSkipping(false);
                setAt(null);
              });
          }}
        />
      ) : finished || (skipping && phase !== "reading") ? (
        <div className="ob-says">
          <p className="ob-value">That's all I need.</p>
          <button
            type="button"
            className="button"
            disabled={skipping}
            onClick={onContinue}
          >
            {skipping
              ? "Skipping…"
              : next === "plan"
                ? "Write my strategy"
                : "See your brand"}
            {skipping ? null : <ArrowRight size={16} aria-hidden="true" />}
          </button>
          {questions.length > 0 ? (
            <button
              type="button"
              className="button button-ghost button-small"
              onClick={() => setAt(questions[0]?.id ?? null)}
            >
              Change answers
            </button>
          ) : null}
        </div>
      ) : (
        <p className="ob-says muted" aria-live="polite">
          {questions.length > 0
            ? "Thanks. I'm finishing the read."
            : composing !== null
              ? `Now I'm putting your ${composing} sections together: your promise, your voice and the questions I still have.`
              : "My questions come when the read lands."}
        </p>
      )}

      {found || brain ? (
        // Open while the read is the only thing on screen; folded once a
        // question or the next step asks for attention.
        <details
          className="ob-fold ob-found"
          open={running && !(asking && question)}
        >
          <summary>
            <h2>What I found so far</h2>
            {found ? (
              <span className="ob-small num">
                {found.saved} of {found.total} sections
              </span>
            ) : null}
          </summary>
          {brain ? (
            <ul className="ob-found-list">
              {brandTiles(brain, async () => {})
                .slice(0, MAX_FOUND)
                .map((tile) => (
                  <li key={tile.id}>
                    <span className="ob-small muted">{tile.label}</span>
                    <b>{tile.value}</b>
                    <span className="ob-tile-source">
                      Source:{" "}
                      {sourceHost(
                        tileSource(
                          tile,
                          brandProfile(brain),
                          overview.websiteUrl,
                        ),
                      )}
                    </span>
                  </li>
                ))}
            </ul>
          ) : found ? (
            <>
              {found.sections.length > 0 ? (
                // The latest sections Cuso saved, as he saves them.
                <ul className="ob-found-list">
                  {found.sections.slice(-MAX_FOUND).map((section) => (
                    <li key={section.key}>
                      <span className="ob-small muted">
                        {BRAND_SECTIONS[section.key].title}
                      </span>
                      <b>{section.headline}</b>
                    </li>
                  ))}
                </ul>
              ) : null}
              {composing !== null ? (
                <p className="muted">All {composing} sections are in.</p>
              ) : (
                <div className="ob-skeletons">
                  {Array.from(
                    {
                      length: Math.min(
                        Math.max(found.total - found.saved, 0),
                        MAX_FOUND,
                      ),
                    },
                    (_, skeleton) => (
                      // Placeholders have no identity beyond their place.
                      <SkeletonTile key={skeleton} />
                    ),
                  )}
                </div>
              )}
            </>
          ) : null}
        </details>
      ) : null}
    </section>
  );
}

interface QuestionReplyProps {
  question: CusoMessage;
  onReply: (text: string) => Promise<void>;
}

/** Cuso stopped to ask the founder something in words. */
function QuestionReply({ question, onReply }: QuestionReplyProps) {
  const [text, setText] = useState("");
  return (
    <form
      className="ob-says"
      action={async () => {
        const reply = text.trim();
        if (!reply) return;
        await onReply(reply);
        setText("");
      }}
    >
      <p className="ob-value">{question.content}</p>
      <textarea
        className="ob-textarea"
        rows={3}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="Your answer"
        aria-label="Your answer"
      />
      <SubmitButton className="button">Send</SubmitButton>
    </form>
  );
}
