// @vitest-environment happy-dom

import type { CmoOverview } from "@sokosumi/core-client";
import { MotionGlobalConfig } from "motion/react";
import { Activity, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  cmoBilling,
  cmoOverview,
  cmoStrategyVersion,
} from "../../test-fixtures/cmo";
import {
  asking,
  brain,
  draft,
  richBrain,
  strategy,
  work,
} from "../../test-fixtures/onboarding";
import { Onboarding } from "../onboarding";
import { inertOnboardingActions, type OnboardingActions } from "./actions";
import { BrandStep } from "./brand-step";
import { OnboardingFlow } from "./flow";
import { LaunchStep } from "./launch-step";
import { PlanStep } from "./plan-step";
import { PRESS_MS, QuestionCard, useAnswers } from "./questions";

// happy-dom cannot run Web Animations; motion's would reject on unmount.
MotionGlobalConfig.skipAnimations = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  window.scrollTo = vi.fn();
  window.sessionStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((element) =>
    element.textContent?.startsWith(text),
  );
  if (!found) throw new Error(`No button "${text}"`);
  return found;
}

/** Clicks, and lets a tapped answer's press run out (PRESS_MS). */
async function press(text: string) {
  vi.useFakeTimers();
  try {
    await act(async () => {
      button(text).click();
      vi.advanceTimersByTime(PRESS_MS);
    });
  } finally {
    vi.useRealTimers();
  }
}
const text = () => container.textContent ?? "";

/** A Core call the test answers when it chooses. */
function pending() {
  let answer = (_refusal: string | null) => {};
  const call = vi.fn(
    () => new Promise<string | null>((resolve) => (answer = resolve)),
  );
  return { call, answer: (refusal: string | null) => answer(refusal) };
}

function typeInto(input: HTMLInputElement | null, value: string) {
  if (!input) throw new Error("No input");
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Text a browser fill or autofill left in the field without React seeing an input event. */
function fillSilently(input: HTMLInputElement | null, value: string) {
  if (!input) throw new Error("No input");
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set?.call(input, value);
}

const noop = async () => {};

it("throttles polling in a hidden tab and restarts the interval after Activity reveal", async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("visible");
  try {
    const loadState = vi.fn(async () => ({ overview: null, messages: [] }));
    const actions = actionsFor({ loadState });
    const overview = asking({ onboardingStep: "strategy" });
    const renderFlow = (mode: "visible" | "hidden") =>
      act(async () =>
        root.render(
          <Activity mode={mode}>
            <OnboardingFlow
              overview={overview}
              messages={[]}
              actions={actions}
            />
          </Activity>,
        ),
      );
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });

    await renderFlow("visible");
    await advance(2_500);
    expect(loadState).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("hidden");
    await advance(17_500);
    expect(loadState).toHaveBeenCalledTimes(1);
    await advance(2_500);
    expect(loadState).toHaveBeenCalledTimes(2);

    await renderFlow("hidden");
    await advance(30_000);
    expect(loadState).toHaveBeenCalledTimes(2);
    await renderFlow("visible");
    await advance(2_500);
    expect(loadState).toHaveBeenCalledTimes(2);
    visibility.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(loadState).toHaveBeenCalledTimes(3);
  } finally {
    visibility.mockRestore();
    vi.useRealTimers();
  }
});

it("never polls from a hidden tab once hired, since each poll renews the session", async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("hidden");
  try {
    const loadState = vi.fn(async () => ({ overview: null, messages: [] }));
    await act(async () =>
      root.render(
        <OnboardingFlow
          overview={{ ...asking(), onboardingStep: "done" }}
          messages={[]}
          actions={actionsFor({ loadState })}
        />,
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(loadState).not.toHaveBeenCalled();

    visibility.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(loadState).toHaveBeenCalledTimes(1);
  } finally {
    visibility.mockRestore();
    vi.useRealTimers();
  }
});

it("opens the Cuso picker from the hire form account menu", async () => {
  await act(async () =>
    root.render(
      <Onboarding
        signOut={noop}
        cusoPicker
        onboard={async (previous) => previous}
      />,
    ),
  );

  await press("Account");

  expect(container.querySelector('a[href="/?cusos=1"]')?.textContent).toBe(
    "Your Cusos",
  );
});

it("leaves the Cuso picker out of the hire form account menu without a Cuso", async () => {
  await act(async () =>
    root.render(
      <Onboarding
        signOut={noop}
        onboard={async (previous) => previous}
        cusoPicker={false}
      />,
    ),
  );

  await press("Account");

  expect(container.querySelector('a[href="/?cusos=1"]')).toBeNull();
});

it("links a refused second hire to the person's unpaid Cuso", async () => {
  await act(async () =>
    root.render(
      <Onboarding
        onboard={async (previous) => ({
          ...previous,
          attempt: previous.attempt + 1,
          errors: { form: "Your Cuso for old.io is not subscribed yet." },
          unpaidCuso: { href: "/?project=project-0", businessName: "old.io" },
        })}
      />,
    ),
  );

  typeInto(container.querySelector("#ob-website"), "acme.io");
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[type="submit"]')
      ?.click(),
  );

  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("old.io");
  expect(alert?.querySelector("a")?.getAttribute("href")).toBe(
    "/?project=project-0",
  );
  expect(alert?.textContent).not.toContain("Top up");
});

// The questions: a tap shows at once, a failed save takes it back.

const QUESTION = {
  id: "households",
  question: "Are households your largest customer group?",
};

function Card({ save }: { save: () => Promise<void> }) {
  const [[question], answer] = useAnswers([QUESTION], save);
  return (
    <QuestionCard
      question={question as typeof QUESTION}
      topic="Target customers"
      index={0}
      answered={[false]}
      onAnswer={(value, note) => answer(QUESTION.id, value, note)}
    />
  );
}

it("shows a tapped answer at once, before the save returns", async () => {
  let finish = () => {};
  await act(async () =>
    root.render(
      <Card save={() => new Promise<void>((resolve) => (finish = resolve))} />,
    ),
  );
  await press("Yes");
  expect(button("Yes").getAttribute("aria-pressed")).toBe("true");
  expect(button("No").disabled).toBe(false);
  await act(async () => finish());
});

it("takes the answer back and says so when the save fails", async () => {
  let fail = () => {};
  await act(async () =>
    root.render(
      <Card
        save={() =>
          new Promise<void>((_, reject) => (fail = () => reject(new Error())))
        }
      />,
    ),
  );
  await press("Not sure");
  expect(button("Not sure").getAttribute("aria-pressed")).toBe("true");
  await act(async () => fail());
  expect(button("Not sure").getAttribute("aria-pressed")).toBe("false");
  expect(text()).toContain("That didn't save.");
});

it("answers No at once, and sends details typed first with the tap", async () => {
  const save = vi.fn(async () => {});
  await act(async () =>
    root.render(
      <QuestionCard
        question={QUESTION}
        topic="Target customers"
        index={0}
        answered={[false]}
        onAnswer={save}
      />,
    ),
  );
  await press("No");
  expect(save).toHaveBeenLastCalledWith("no", undefined);
  await press("Add more details");
  typeInto(
    container.querySelector<HTMLInputElement>(
      'input[aria-label="More details"]',
    ),
    "Businesses",
  );
  await press("Yes");
  expect(save).toHaveBeenLastCalledWith("yes", "Businesses");
});

// Site, held until the founder moves on.

function actionsFor(overrides: Partial<OnboardingActions> = {}) {
  const answered = new Map<string, "yes" | "no" | "unsure">();
  const withAnswers = (): CmoOverview => ({
    ...asking(),
    brandBrain: {
      ...brain,
      questions: (brain.questions ?? []).map((question) => ({
        ...question,
        answer: answered.get(question.id),
      })),
    },
  });
  return {
    ...inertOnboardingActions(asking()),
    retryLearning: async () => ({ overview: asking(), error: null }),
    requestStrategy: vi.fn(async () => ({ overview: null, error: null })),
    approveStrategy: vi.fn(async () => draft(cmoStrategyVersion(new Date()))),
    approveBrandBrain: vi.fn(async () => draft()),
    answerBrandQuestion: vi.fn(async ({ questionId, answer }) => {
      answered.set(questionId, answer);
      return withAnswers();
    }),
    skipBrandQuestions: vi.fn(async () => asking()),
    saveBrandBrain: async () => asking(),
    answerPlanQuestion: async () => draft(),
    finishAccounts: vi.fn(() => new Promise<never>(() => {})),
    signOut: noop,
    ...overrides,
  } satisfies OnboardingActions;
}

it("does not ask for Google while Cuso reads: that waits for Launch", async () => {
  const overview = asking();
  overview.measurement = overview.measurement.map((source) => ({
    ...source,
    status: "none",
  }));
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        actions={actionsFor()}
      />,
    ),
  );
  expect(container.querySelector("dialog[open]")).toBeNull();
  expect(text()).not.toContain("Connect Google");
});

it("offers both Google sources to a founder back from Google, without blocking the questions", async () => {
  const overview = asking();
  overview.measurement = overview.measurement.map((source) => ({
    ...source,
    status: "none",
  }));
  const connectMeasurement = vi.fn(async () => ({
    url: null,
    error: "Try again.",
  }));
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        googleSetup={{ error: null }}
        actions={actionsFor({ connectMeasurement })}
      />,
    ),
  );
  const dialog = container.querySelector("dialog[open]");
  expect(dialog?.textContent).not.toContain("Shopify");
  const choices = dialog?.querySelectorAll<HTMLInputElement>(
    'input[name="setupGoogle"]',
  );
  expect(choices).toHaveLength(2);
  const submit = dialog?.querySelector<HTMLButtonElement>(
    'button[type="submit"]',
  );
  await act(async () => submit?.click());
  expect(text()).toContain("Try again.");
  await act(async () => choices?.[0]?.click());
  await act(async () => submit?.click());
  expect(connectMeasurement.mock.calls).toEqual([
    ["google_analytics", "research", true, "both"],
    ["google_search_console", "research", false, "search_console"],
  ]);
  await press("Back to setup");
  await press("Yes");
  expect(text()).toContain("2 of 2");
});

it("reuses Analytics and offers only the missing Search Console connection", async () => {
  const overview = asking();
  overview.measurement = cmoOverview().measurement;
  const connectMeasurement = vi.fn(async () => ({ url: null, error: null }));
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        googleSetup={{ error: null }}
        actions={actionsFor({ connectMeasurement })}
      />,
    ),
  );
  const dialog = container.querySelector("dialog[open]");
  expect(dialog?.textContent).toContain("Connected");
  expect(dialog?.querySelectorAll('input[name="setupGoogle"]')).toHaveLength(1);
  await act(async () =>
    dialog?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click(),
  );
  expect(connectMeasurement.mock.calls).toEqual([
    ["google_search_console", "research", false, "both"],
  ]);
});

it("does not offer to connect accounts inherited by a test copy", async () => {
  const overview = asking();
  overview.measurement = overview.measurement.map((source) => ({
    ...source,
    readOnly: true,
  }));
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overview}
        messages={[]}
        actions={actionsFor()}
      />,
    ),
  );
  expect(text()).not.toContain("Connect Google");
});

it("ignores a late Google redirect once setup is dismissed", async () => {
  const redirect = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => {});
  const { promise, resolve } = Promise.withResolvers<{
    url: string;
    error: null;
  }>();
  try {
    await act(async () =>
      root.render(
        <OnboardingFlow
          overview={asking()}
          messages={[]}
          googleSetup={{ error: null }}
          actions={actionsFor({ connectMeasurement: () => promise })}
        />,
      ),
    );
    const connect = container.querySelector<HTMLButtonElement>(
      '.google-dialog button[type="submit"]',
    );
    expect(connect).toBeTruthy();
    act(() => {
      connect?.click();
    });
    await press("Back to setup");
    await act(async () =>
      resolve({ url: "https://example.test/authorize", error: null }),
    );
    expect(redirect).not.toHaveBeenCalled();
  } finally {
    redirect.mockRestore();
  }
});

it("keeps a finished Site on screen until See your brand", async () => {
  const actions = actionsFor();
  await act(async () =>
    root.render(
      <OnboardingFlow overview={asking()} messages={[]} actions={actions} />,
    ),
  );
  expect(text()).toContain("1 of 2");
  await press("Yes");
  expect(text()).toContain("2 of 2");
  await press("No");
  // Everything is answered, so Brand is next; the Site waits for the founder.
  expect(text()).toContain("That's all I need.");
  expect(text()).not.toContain("Looks like us");
  await press("See your brand");
  expect(text()).toContain("Looks like us");
});

it("tells the founder they can close the page and come back", async () => {
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={asking()}
        messages={[]}
        actions={actionsFor()}
      />,
    ),
  );
  expect(text()).toContain(
    "You can close this page and come back any time to continue.",
  );
});

it("moves to the next question before the save returns", async () => {
  const actions = actionsFor({
    answerBrandQuestion: vi.fn(() => new Promise<CmoOverview>(() => {})),
  });
  await act(async () =>
    root.render(
      <OnboardingFlow overview={asking()} messages={[]} actions={actions} />,
    ),
  );
  await press("Yes");
  expect(text()).toContain("2 of 2");
});

it("lets the founder change answers from the finished Site", async () => {
  const actions = actionsFor();
  await act(async () =>
    root.render(
      <OnboardingFlow overview={asking()} messages={[]} actions={actions} />,
    ),
  );
  await press("Yes");
  await press("Not sure");
  expect(text()).toContain("That's all I need.");
  await press("Change answers");
  expect(text()).toContain("1 of 2");
  expect(button("Yes").getAttribute("aria-pressed")).toBe("true");
});

it("skips the questions for later and still reaches Brand", async () => {
  const actions = actionsFor();
  await act(async () =>
    root.render(
      <OnboardingFlow overview={asking()} messages={[]} actions={actions} />,
    ),
  );
  await press("Skip for now");
  expect(actions.skipBrandQuestions).toHaveBeenCalledTimes(1);
  expect(text()).toContain("That's all I need.");
  await press("See your brand");
  expect(text()).toContain("Looks like us");
  expect(text()).toContain("2 questions left");
});

it("unlocks See your brand immediately once the reveal lands, even while research still runs", async () => {
  const answered = new Map<string, "yes" | "no" | "unsure">();
  const runningWithReveal = (
    overrides: Partial<CmoOverview> = {},
  ): CmoOverview =>
    asking({
      botStatus: "RUNNING",
      work: work("research"),
      brandBrain: {
        ...richBrain,
        questions: (richBrain.questions ?? []).map((question) => ({
          ...question,
          answer: answered.get(question.id),
        })),
      },
      ...overrides,
    });
  let polledOverview: CmoOverview = runningWithReveal();
  const actions = actionsFor({
    loadState: vi.fn(async () => ({ overview: polledOverview, messages: [] })),
    answerBrandQuestion: vi.fn(async ({ questionId, answer }) => {
      answered.set(questionId, answer);
      polledOverview = runningWithReveal();
      return polledOverview;
    }),
    approveBrandBrain: vi.fn(async () => {
      polledOverview = runningWithReveal({ brandBrainConfirmedAt: new Date() });
      return polledOverview;
    }),
  });
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={polledOverview}
        messages={[]}
        actions={actions}
      />,
    ),
  );
  expect(text()).not.toContain("What I found so far");
  await press("Yes");
  await press("No");
  expect(text()).toContain("That's all I need.");
  expect(button("See your brand").disabled).toBe(false);
  await press("See your brand");
  // The research turn wrapping up (50 seconds on 2026-12-18) does not hold
  // the founder: they confirm at once and wait on the Plan step.
  expect(text()).toContain("Here's acme.io as I see it.");
  expect(text()).not.toContain("Finishing up");
  expect(button("Looks like us").disabled).toBe(false);
  await press("Looks like us");
  expect(actions.approveBrandBrain).toHaveBeenCalledTimes(1);
  // One turn per bot: Core starts the plan itself when the research ends.
  expect(actions.requestStrategy).not.toHaveBeenCalled();
  expect(text()).not.toContain("Here's acme.io as I see it.");
  expect(text()).not.toContain("didn't go through");
});

it("waits on Site with a finishing note when questions finish before the reveal lands", async () => {
  const answered = new Map<string, "yes" | "no" | "unsure">();
  const runningWithoutReveal = (): CmoOverview =>
    asking({
      work: work("research"),
      brandBrain: {
        ...brain,
        questions: (brain.questions ?? []).map((question) => ({
          ...question,
          answer: answered.get(question.id),
        })),
      },
    });
  const actions = actionsFor({
    answerBrandQuestion: vi.fn(async ({ questionId, answer }) => {
      answered.set(questionId, answer);
      return runningWithoutReveal();
    }),
  });
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={runningWithoutReveal()}
        messages={[]}
        actions={actions}
      />,
    ),
  );
  await press("Yes");
  await press("No");
  expect(text()).toContain("Thanks. I'm finishing the read.");
  expect(text()).not.toContain("See your brand");
  expect(text()).not.toContain("Looks like us");
});

it("shows Skip at once as a finished card, pending until it lands", async () => {
  let land = () => {};
  const actions = actionsFor({
    skipBrandQuestions: vi.fn(
      () =>
        new Promise<CmoOverview>((resolve) => (land = () => resolve(asking()))),
    ),
  });
  await act(async () =>
    root.render(
      <OnboardingFlow overview={asking()} messages={[]} actions={actions} />,
    ),
  );
  await press("Skip for now");
  expect(text()).toContain("That's all I need.");
  expect(button("Skipping").disabled).toBe(true);
  await act(async () => land());
  expect(button("See your brand").disabled).toBe(false);
});

it("opens Brand directly on a reload with nothing left to ask", async () => {
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={asking()}
        messages={[]}
        skipped={["questions"]}
        actions={actionsFor()}
      />,
    ),
  );
  expect(text()).toContain("Looks like us");
  expect(text()).not.toContain("That's all I need.");
});

it("approves the Brand Brain, then asks for the plan", async () => {
  const actions = actionsFor();
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={asking()}
        messages={[]}
        skipped={["questions"]}
        actions={actions}
      />,
    ),
  );
  await press("Looks like us");
  expect(actions.approveBrandBrain).toHaveBeenCalledTimes(1);
  expect(actions.requestStrategy).toHaveBeenCalledWith(undefined);
});

it("lets the founder confirm while Cuso writes the plan he started, and shows its progress", async () => {
  // The plan starts when the research ends, before the founder confirms.
  const writing = asking({ botStatus: "RUNNING", work: work("strategy") });
  const actions = actionsFor({
    approveBrandBrain: vi.fn(async () =>
      asking({
        botStatus: "RUNNING",
        work: work("strategy"),
        brandBrainConfirmedAt: new Date(),
      }),
    ),
  });
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={writing}
        messages={[]}
        skipped={["questions"]}
        actions={actions}
      />,
    ),
  );
  expect(text()).not.toContain("Finishing up");
  expect(button("Looks like us").disabled).toBe(false);
  await press("Looks like us");
  // Core hands the running plan back; nothing new starts.
  expect(actions.requestStrategy).toHaveBeenCalledWith(undefined);
  expect(text()).toContain("Writing your strategy");
});

it("opens a plan Cuso already wrote on Looks like us, without planning again", async () => {
  const actions = actionsFor({ approveBrandBrain: vi.fn(async () => draft()) });
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={draft({ brandBrainConfirmedAt: null })}
        messages={[]}
        skipped={["questions"]}
        actions={actions}
      />,
    ),
  );
  await press("Looks like us");
  expect(actions.approveBrandBrain).toHaveBeenCalledTimes(1);
  expect(actions.requestStrategy).not.toHaveBeenCalled();
  expect(text()).toContain("Approve strategy");
});

// Brand: a tile opens the side panel.

it("opens a tile into the side panel with a way to say what is off", async () => {
  const sent = vi.fn(async () => {});
  await act(async () =>
    root.render(
      <BrandStep
        overview={draft({ brandBrainConfirmedAt: null, strategy: null })}
        messages={[]}
        onCorrect={sent}
        onSave={noop}
        onAnswer={noop}
        onApprove={async () => null}
      />,
    ),
  );
  expect(container.querySelector("aside")).toBeNull();
  // The whole tile is the button.
  const tile = [
    ...container.querySelectorAll<HTMLButtonElement>("button.ob-tile"),
  ].find((candidate) => candidate.textContent?.startsWith("What you sell"));
  expect(tile?.getAttribute("aria-expanded")).toBe("false");
  await act(async () => tile?.click());
  expect(tile?.getAttribute("aria-expanded")).toBe("true");
  const panel = container.querySelector("aside");
  expect(panel?.getAttribute("aria-label")).toBe("What you sell");
  expect(panel?.textContent).toContain("Rocket Pro");
  // One labelled field, not a bare placeholder.
  expect(panel?.querySelector('label[for="ob-tell"]')?.textContent).toBe(
    "Tell Cuso what's off",
  );
  expect(panel?.querySelectorAll("form")).toHaveLength(1);
  typeInto(
    panel?.querySelector<HTMLInputElement>("#ob-tell") ?? null,
    "Rocket Pro costs $149",
  );
  await act(async () =>
    [...(panel?.querySelectorAll("button") ?? [])]
      .find((candidate) => candidate.textContent === "Send")
      ?.click(),
  );
  expect(sent).toHaveBeenCalledWith("Rocket Pro costs $149");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Close"]')?.click(),
  );
  expect(container.querySelector("aside")).toBeNull();
});

it("sends a Brand Brain correction that is in the field but not in React's state", async () => {
  const sent = vi.fn(async () => {});
  await act(async () =>
    root.render(
      <BrandStep
        overview={draft({ brandBrainConfirmedAt: null, strategy: null })}
        messages={[]}
        onCorrect={sent}
        onSave={noop}
        onAnswer={noop}
        onApprove={async () => null}
      />,
    ),
  );
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>("button.ob-tile")]
      .find((tile) => tile.textContent?.startsWith("What you sell"))
      ?.click(),
  );
  fillSilently(
    container.querySelector<HTMLInputElement>("aside #ob-tell"),
    "Rocket Pro costs $149",
  );
  await act(async () => button("Send").click());

  expect(sent).toHaveBeenCalledWith("Rocket Pro costs $149");
});

it("keeps a Brand Brain correction in the field when it does not send", async () => {
  await act(async () =>
    root.render(
      <BrandStep
        overview={draft({ brandBrainConfirmedAt: null, strategy: null })}
        messages={[]}
        onCorrect={async () => {
          throw new Error("offline");
        }}
        onSave={noop}
        onAnswer={noop}
        onApprove={async () => null}
      />,
    ),
  );
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>("button.ob-tile")]
      .find((tile) => tile.textContent?.startsWith("What you sell"))
      ?.click(),
  );
  typeInto(
    container.querySelector<HTMLInputElement>("aside #ob-tell"),
    "Rocket Pro costs $149",
  );
  await act(async () => button("Send").click());

  expect(text()).toContain("That didn't send. Try again.");
  expect(
    container.querySelector<HTMLInputElement>("aside #ob-tell")?.value,
  ).toBe("Rocket Pro costs $149");
});

it("clears the updating banner after the stale timeout when a correction goes unanswered", async () => {
  vi.useFakeTimers();
  try {
    const sent = vi.fn(async () => {});
    const renderStep = (botStatus: CmoOverview["botStatus"]) =>
      root.render(
        <BrandStep
          overview={draft({
            brandBrainConfirmedAt: null,
            strategy: null,
            botStatus,
          })}
          messages={[]}
          onCorrect={sent}
          onSave={noop}
          onAnswer={noop}
          onApprove={async () => null}
        />,
      );

    await act(async () => renderStep("IDLE"));

    const tile = [
      ...container.querySelectorAll<HTMLButtonElement>("button.ob-tile"),
    ].find((candidate) => candidate.textContent?.startsWith("What you sell"));
    await act(async () => tile?.click());
    typeInto(
      container.querySelector<HTMLInputElement>("aside #ob-tell"),
      "Price is $149",
    );
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>("aside button")]
        .find((candidate) => candidate.textContent === "Send")
        ?.click(),
    );
    expect(text()).toContain("Updating your Brand Brain");

    // Idle bots time out after 30s if no reply arrives.
    await act(async () => {
      vi.advanceTimersByTime(29_999);
    });
    expect(text()).toContain("Updating your Brand Brain");

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(text()).not.toContain("Updating your Brand Brain");
    expect(text()).toContain("That change didn't come through.");

    // A new correction whose bot starts RUNNING switches to the 240s grace window.
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Close"]')
        ?.click(),
    );
    const reopenTile = [
      ...container.querySelectorAll<HTMLButtonElement>("button.ob-tile"),
    ].find((candidate) => candidate.textContent?.startsWith("What you sell"));
    await act(async () => reopenTile?.click());
    typeInto(
      container.querySelector<HTMLInputElement>("aside #ob-tell"),
      "Updated positioning",
    );
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>("aside button")]
        .find((candidate) => candidate.textContent === "Send")
        ?.click(),
    );
    await act(async () => renderStep("RUNNING"));
    expect(text()).toContain("Updating your Brand Brain");

    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(text()).toContain("Updating your Brand Brain");

    await act(async () => {
      vi.advanceTimersByTime(210_000);
    });
    expect(text()).not.toContain("Updating your Brand Brain");
    expect(text()).toContain("That change didn't come through.");
  } finally {
    vi.useRealTimers();
  }
});

// Brand during onboarding: Cuso writes the plan meanwhile, so a correction
// or an edit is a fix on its section, which Core runs after the plan and
// fits the plan to.

const writingPlan = (offerFix?: { fixed: boolean }) =>
  draft({
    brandBrainConfirmedAt: null,
    strategy: null,
    botStatus: "RUNNING",
    work: work("strategy", { change: null }),
    brandBrain: {
      ...brain,
      profile: {
        offer: {
          answer: "Rockets for founders",
          findings: [],
          ...(offerFix
            ? {
                fix: {
                  note: "Rocket Pro costs $149",
                  at: "2026-11-16T10:00:00Z",
                  ...offerFix,
                },
              }
            : {}),
        },
      },
    },
  });

async function openSell(
  overview: CmoOverview,
  onFix = vi.fn(async () => null),
) {
  const onCorrect = vi.fn(async () => {});
  const onSave = vi.fn(async () => {});
  await act(async () =>
    root.render(
      <BrandStep
        overview={overview}
        messages={[]}
        onCorrect={onCorrect}
        onFix={onFix}
        onSave={onSave}
        onAnswer={noop}
        onApprove={async () => null}
      />,
    ),
  );
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>("button.ob-tile")]
      .find((tile) => tile.textContent?.startsWith("What you sell"))
      ?.click(),
  );
  return { onCorrect, onSave, onFix };
}

it("sends a correction made while the plan is written as a fix on its section", async () => {
  const { onCorrect, onFix } = await openSell(writingPlan());
  typeInto(
    container.querySelector<HTMLInputElement>("#ob-tell"),
    "Rocket Pro costs $149",
  );
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>("aside button")]
      .find((candidate) => candidate.textContent === "Send")
      ?.click(),
  );
  expect(onFix).toHaveBeenCalledWith("offer", "Rocket Pro costs $149");
  expect(onCorrect).not.toHaveBeenCalled();
});

it("fits the plan to an edit the founder made before Looks like us", async () => {
  const { onCorrect, onSave, onFix } = await openSell(writingPlan());
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>("aside button")]
      .find((candidate) => candidate.textContent === "Edit")
      ?.click(),
  );
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        'aside form.bp-editor button[type="submit"]',
      )
      ?.click(),
  );
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(onFix).toHaveBeenCalledWith(
    "offer",
    expect.stringContaining("edited"),
  );
  expect(onCorrect).not.toHaveBeenCalled();
});

it("says a waiting fix follows the strategy, how long, and lets the founder approve", async () => {
  await openSell(writingPlan({ fixed: false }));
  expect(container.querySelector("aside")?.textContent).toContain(
    "Cuso is writing your strategy now. He makes this fix as soon as he is done, usually within 15 minutes",
  );
  expect(button("Looks like us").disabled).toBe(false);
});

it("holds Looks like us while Cuso runs a fix", async () => {
  await openSell({
    ...writingPlan({ fixed: false }),
    work: work("strategy", { change: "fix" }),
  });
  expect(container.querySelector("aside")?.textContent).toContain(
    "Cuso is fixing this now.",
  );
  expect(button("Cuso is updating").disabled).toBe(true);
});

it("wires the Brand step's fixes to Core's fix queue", async () => {
  const fixBrandSection = vi.fn(async () => null);
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={writingPlan()}
        messages={[]}
        skipped={["questions"]}
        actions={actionsFor({ fixBrandSection })}
      />,
    ),
  );
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>("button.ob-tile")]
      .find((tile) => tile.textContent?.startsWith("What you sell"))
      ?.click(),
  );
  typeInto(
    container.querySelector<HTMLInputElement>("#ob-tell"),
    "Rocket Pro costs $149",
  );
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>("aside button")]
      .find((candidate) => candidate.textContent === "Send")
      ?.click(),
  );
  expect(fixBrandSection).toHaveBeenCalledWith(
    "offer",
    "Rocket Pro costs $149",
  );
});

it("resets the section editor when switching brand tiles", async () => {
  const section = (answer: string) => ({
    answer,
    findings: [
      { point: answer, evidence: "fact" as const, confidence: "high" as const },
    ],
  });
  await act(async () =>
    root.render(
      <BrandStep
        overview={draft({
          brandBrainConfirmedAt: null,
          strategy: null,
          brandBrain: {
            ...brain,
            profile: {
              offer: section("Rockets for founders"),
              customers: section("Founders buy them"),
            },
          },
        })}
        messages={[]}
        onCorrect={noop}
        onSave={noop}
        onAnswer={noop}
        onApprove={async () => null}
      />,
    ),
  );
  const tileNamed = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("button.ob-tile")].find(
      (candidate) => candidate.textContent?.startsWith(label),
    );
  const editInPanel = () =>
    [...container.querySelectorAll<HTMLButtonElement>("aside button")].find(
      (candidate) => candidate.textContent === "Edit",
    );
  const editor = () => container.querySelector("aside form.bp-editor");

  await act(async () => tileNamed("What you sell")?.click());
  expect(container.querySelector("aside")?.getAttribute("aria-label")).toBe(
    "What you sell",
  );
  expect(container.querySelector("aside")?.textContent).toContain(
    "Rockets for founders",
  );
  await act(async () => editInPanel()?.click());
  expect(editor()).not.toBeNull();
  const headline = editor()?.querySelector("input");
  expect(headline).not.toBeNull();
  typeInto(headline ?? null, "Wrong headline for sell");
  expect(headline?.value).toBe("Wrong headline for sell");
  // Open another editable tile without closing: the editor must remount.
  await act(async () => tileNamed("Who buys")?.click());
  expect(container.querySelector("aside")?.getAttribute("aria-label")).toBe(
    "Who buys",
  );
  expect(container.querySelector("aside")?.textContent).toContain(
    "Founders buy them",
  );
  expect(editor()).toBeNull();
  await act(async () => editInPanel()?.click());
  expect(editor()?.querySelector("input")?.value).toBe("");
});

// Plan: a change, a pace, a budget put the plan away until Cuso answers.

async function renderPlan(
  onRequest: (note?: string) => Promise<string | null>,
  onSetAds: (monthly: number, currency: string) => Promise<string | null>,
) {
  await act(async () =>
    root.render(
      <PlanStep
        overview={cmoOverview({
          onboardingStep: "strategy",
          viewerCanApprove: true,
          strategy: {
            ...strategy,
            pace: { level: "active", why: "One a day", perWeek: 7 },
            ads: {
              monthly: 300,
              currency: "EUR",
              expect: "Some sales",
              without: "Organic only",
            },
          },
        })}
        phase="review"
        onRequest={onRequest}
        onSetAds={onSetAds}
        onAnswer={noop}
        onUpdate={async () => null}
        onApprove={noop}
        ahead={{ label: "Launch", onClick: () => {} }}
      />,
    ),
  );
}

const planHidden = () =>
  container.querySelector(".ob-plan-body")?.hasAttribute("hidden");
const replanning = () => text().includes("Cuso is re-planning your month");

it("keeps the plan on screen and says Cuso is changing it while a brand fix patches it", async () => {
  await act(async () =>
    root.render(
      <PlanStep
        overview={draft({
          viewerCanApprove: true,
          work: work("strategy", { change: "fix" }),
        })}
        phase="review"
        onRequest={async () => null}
        onSetAds={async () => null}
        onAnswer={noop}
        onUpdate={async () => null}
        onApprove={noop}
      />,
    ),
  );
  expect(planHidden()).toBe(false);
  expect(text()).toContain("Cuso is changing it");
});

it("leaves the volume to the plan: no pace to tap on the strategy", async () => {
  await renderPlan(
    async () => null,
    async () => null,
  );
  expect(() => button("All-in")).toThrow();
  // What each plan makes, per network, instead of a pace.
  // No per-plan post counts on the strategy (owner, 2026-11-23).
  expect(text()).not.toContain("What each plan makes");
});

it("re-plans on a new ad budget at once, and keeps the amount when it is refused", async () => {
  const core = pending();
  await renderPlan(async () => null, core.call);
  // The strategy has ads, so Yes is picked and the amount shows.
  expect(button("Yes").getAttribute("aria-pressed")).toBe("true");
  const amount = 'input[aria-label="Monthly ad budget in EUR"]';
  typeInto(container.querySelector<HTMLInputElement>(amount), "450");
  await press("Change budget");

  expect(core.call).toHaveBeenCalledWith(450, "EUR");
  expect(replanning()).toBe(true);

  await act(async () => core.answer("Not enough credits"));
  expect(replanning()).toBe(false);
  expect(container.querySelector(amount)).not.toBeNull();
});

it("takes the ads out the moment the owner says No", async () => {
  const core = pending();
  await renderPlan(async () => null, core.call);
  await press("No");

  expect(core.call).toHaveBeenCalledWith(0, "EUR");
  expect(replanning()).toBe(true);
  await act(async () => core.answer(null));
});

it("shows the re-planning screen for a written change before Core answers", async () => {
  const core = pending();
  await renderPlan(core.call, async () => null);
  await press("Ask for a change");
  typeInto(
    container.querySelector<HTMLInputElement>("#ob-change-input"),
    "More videos",
  );
  await press("Change it");

  expect(core.call).toHaveBeenCalledWith("More videos");
  expect(replanning()).toBe(true);

  await act(async () => core.answer(null));
  expect(replanning()).toBe(false);
});

it.each([
  ["Add more videos.", "Add more videos. About two minutes"],
  ["Can we post less?", "Can we post less? About two minutes"],
  ["Post more often!", "Post more often! About two minutes"],
  ["More videos", "More videos. About two minutes"],
])("echoes the change %j with one full stop at most", async (asked, shown) => {
  const core = pending();
  await renderPlan(core.call, async () => null);
  await press("Ask for a change");
  typeInto(
    container.querySelector<HTMLInputElement>("#ob-change-input"),
    asked,
  );
  await press("Change it");

  expect(text()).toContain(shown);
  await act(async () => core.answer(null));
});

it("sends a written change that is in the field but not in React's state", async () => {
  const core = pending();
  await renderPlan(core.call, async () => null);
  await press("Ask for a change");
  fillSilently(
    container.querySelector<HTMLInputElement>("#ob-change-input"),
    "More videos",
  );
  await press("Change it");

  expect(core.call).toHaveBeenCalledWith("More videos");
  await act(async () => core.answer(null));
});

it("opens the tab the founder picks, and keeps Results one tap away", async () => {
  await renderPlan(
    async () => null,
    async () => null,
  );
  expect(
    container.querySelector('[role="tab"][aria-selected="true"]')?.textContent,
  ).toBe("Your funnel");
  await act(async () =>
    [...container.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((tab) => tab.textContent === "How we know it works")
      ?.click(),
  );
  expect(text()).toContain("The outcome that matters");
  await act(async () =>
    [...container.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((tab) => tab.textContent === "Your month")
      ?.click(),
  );
  expect(text()).toContain("Up first");
});

it("moves between plan tabs with the arrow keys", async () => {
  await renderPlan(
    async () => null,
    async () => null,
  );
  const selected = () =>
    container.querySelector('[role="tab"][aria-selected="true"]');
  const active = selected();
  expect(active?.textContent).toBe("Your funnel");
  await act(async () => {
    active?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
  });
  expect(selected()?.textContent).toBe("Your month");
  expect(text()).toContain("Up first");
  await act(async () => {
    selected()?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "End", bubbles: true }),
    );
  });
  expect(selected()?.textContent).toBe("How we know it works");
  expect(text()).toContain("The outcome that matters");
  // Connecting the numbers comes after approval, not on the strategy.
  expect(text()).not.toContain("Connect your numbers");
});

it("omits Your month for example-only strategies, preserves fallback selection and focus, and keeps Your funnel if month returns", async () => {
  const renderWithStrategy = (
    nextStrategy: NonNullable<CmoOverview["strategy"]>,
  ) =>
    root.render(
      <PlanStep
        overview={cmoOverview({
          onboardingStep: "strategy",
          viewerCanApprove: true,
          strategy: nextStrategy,
        })}
        phase="review"
        onRequest={async () => null}
        onSetAds={async () => null}
        onAnswer={noop}
        onUpdate={async () => null}
        onApprove={noop}
      />,
    );

  const tabLabels = () =>
    [...container.querySelectorAll('[role="tab"]')].map(
      (element) => element.textContent,
    );
  const selected = () =>
    container.querySelector<HTMLButtonElement>(
      '[role="tab"][aria-selected="true"]',
    );
  const expandStrategy = async () => {
    const toggle = container.querySelector<HTMLButtonElement>(
      ".ob-fullplan-head button",
    );
    if (toggle?.getAttribute("aria-expanded") !== "true") {
      await act(async () => toggle?.click());
    }
  };
  const exampleOnlyStrategy = {
    ...strategy,
    monthWriter: { state: "examples" as const, attempts: 0 },
  };

  // Start with a full-month strategy, expand "The full strategy", and focus "Your month".
  await act(async () => renderWithStrategy(strategy));
  await expandStrategy();
  expect(tabLabels()).toEqual([
    "Your funnel",
    "Your month",
    "How we know it works",
  ]);
  const funnelTab = container.querySelector<HTMLButtonElement>("#ob-tab-plan");
  await act(async () => {
    funnelTab?.focus();
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
  });
  expect(selected()?.textContent).toBe("Your month");
  expect(document.activeElement?.id).toBe("ob-tab-month");
  expect(text()).toContain("Up first");

  // Re-render as example-only: "Your month" disappears, selection and focus move to "Your funnel".
  await act(async () => renderWithStrategy(exampleOnlyStrategy));
  expect(tabLabels()).toEqual(["Your funnel", "How we know it works"]);
  expect(text()).not.toContain("Your month");
  expect(text()).not.toContain("Up first");
  expect(selected()?.textContent).toBe("Your funnel");
  expect(document.activeElement?.id).toBe("ob-tab-plan");
  expect(container.querySelector("#ob-tabpanel-plan")).not.toBeNull();

  // Keyboard navigation sent to the focused element wraps across the two remaining tabs.
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
  });
  expect(selected()?.textContent).toBe("How we know it works");
  expect(document.activeElement?.id).toBe("ob-tab-results");
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
  });
  expect(selected()?.textContent).toBe("Your funnel");
  expect(document.activeElement?.id).toBe("ob-tab-plan");

  // Restoring the full calendar keeps "Your funnel" selected (never re-selects "Your month").
  await act(async () => renderWithStrategy(strategy));
  expect(tabLabels()).toEqual([
    "Your funnel",
    "Your month",
    "How we know it works",
  ]);
  expect(selected()?.textContent).toBe("Your funnel");
  expect(container.querySelector("#ob-tabpanel-plan")).not.toBeNull();

  // Focus inside the "Your month" panel also moves cleanly to "Your funnel" when Month disappears.
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
  });
  expect(selected()?.textContent).toBe("Your month");
  const monthEntry = container.querySelector<HTMLButtonElement>(
    "#ob-tabpanel-month button.ob-entry",
  );
  expect(monthEntry).not.toBeNull();
  await act(async () => monthEntry?.focus());
  expect(document.activeElement).toBe(monthEntry);

  await act(async () => renderWithStrategy(exampleOnlyStrategy));
  expect(selected()?.textContent).toBe("Your funnel");
  expect(document.activeElement?.id).toBe("ob-tab-plan");

  // Focus on an outside control ("Approve strategy") is never stolen when Month disappears.
  await act(async () => renderWithStrategy(strategy));
  await act(async () =>
    container.querySelector<HTMLButtonElement>("#ob-tab-month")?.click(),
  );
  expect(selected()?.textContent).toBe("Your month");
  const approveButton = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find((button) => button.textContent?.includes("Approve strategy"));
  expect(approveButton).toBeDefined();
  await act(async () => approveButton?.focus());
  expect(document.activeElement).toBe(approveButton);

  await act(async () => renderWithStrategy(exampleOnlyStrategy));
  expect(selected()?.textContent).toBe("Your funnel");
  expect(document.activeElement).toBe(approveButton);
});

// Asking for the plan: no second offer while the request is in flight.

it("holds Plan as writing once the plan is requested, until Core reports it", async () => {
  const actions = actionsFor({
    approveBrandBrain: vi.fn(async () => draft({ strategy: null })),
    requestStrategy: vi.fn(async () => ({ overview: null, error: null })),
  });
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={draft({ brandBrainConfirmedAt: null, strategy: null })}
        messages={[]}
        skipped={["questions"]}
        actions={actions}
      />,
    ),
  );
  await press("Looks like us");
  expect(actions.requestStrategy).toHaveBeenCalledTimes(1);
  expect(text()).toContain("Writing your strategy");
  expect(text()).not.toContain("Write my strategy");
});

it("offers Write my plan again when the request is refused", async () => {
  const actions = actionsFor({
    approveBrandBrain: vi.fn(async () => draft({ strategy: null })),
    requestStrategy: vi.fn(async () => ({
      overview: null,
      error: "Not enough credits",
    })),
  });
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={draft({ brandBrainConfirmedAt: null, strategy: null })}
        messages={[]}
        skipped={["questions"]}
        actions={actions}
      />,
    ),
  );
  await press("Looks like us");
  expect(text()).toContain("Write my strategy");
});

it("automatically starts writing the strategy on writing-needed without a manual click", async () => {
  const actions = actionsFor({
    requestStrategy: vi.fn(async () => ({
      overview: draft({ strategy: null, work: work("strategy") }),
      error: null,
    })),
  });
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={draft({ strategy: null })}
        messages={[]}
        skipped={["questions"]}
        actions={actions}
      />,
    ),
  );
  expect(actions.requestStrategy).toHaveBeenCalledTimes(1);
  expect(text()).toContain("Writing your strategy");
  expect(text()).not.toContain("Ready to write your strategy");
});

it("explains final checks clearly when the strategy deck is visible while Cuso finishes", async () => {
  const actions = actionsFor();
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={draft({
          strategy: {
            ...draft().strategy!,
            changes: ["Tightened the offer."],
          },
          work: work("strategy"),
          strategyCalendarIncomplete: false,
        })}
        messages={[]}
        skipped={["questions"]}
        actions={actions}
      />,
    ),
  );
  expect(text()).toContain("Final checks against your brand");
  expect(text()).toContain(
    "You can read through your strategy now. Approve unlocks as soon as final checks finish.",
  );
  expect(text()).toContain("Final checks running");
  expect(text()).not.toContain("Cuso is finishing");
});

it("offers Write my plan again when the request throws", async () => {
  const actions = actionsFor({
    requestStrategy: vi.fn(async () => {
      throw new Error("connection lost");
    }),
  });
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={draft({ strategy: null })}
        messages={[]}
        skipped={["questions"]}
        actions={actions}
      />,
    ),
  );
  expect(text()).toContain("Write my strategy");
  await press("Write my strategy");
  expect(text()).toContain("Write my strategy");
  expect(text()).toContain("That didn't go through");
  expect(text()).not.toContain("Writing your strategy");
});

// Revisiting a finished step from the markers.

const markerButtons = () =>
  [...container.querySelectorAll(".ob-steps button")].map((element) =>
    element.textContent?.replace(/^\d/, ""),
  );

it("revisits Brand from the markers and leads forward again, never back to Site", async () => {
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={draft()}
        messages={[]}
        skipped={["questions"]}
        actions={actionsFor()}
      />,
    ),
  );
  expect(text()).toContain("Approve strategy");
  // Site is done but not revisitable; Brand is.
  expect(markerButtons()).toEqual(["Brand"]);
  await act(async () =>
    container
      .querySelectorAll<HTMLButtonElement>(".ob-steps button")[0]
      ?.click(),
  );
  expect(text()).toContain("Here's acme.io as I see it.");
  expect(
    container.querySelector(".ob-step.now")?.getAttribute("aria-current"),
  ).toBe("step");
  expect(text()).not.toContain("Approve strategy");
  await press("Continue to Strategy");
  expect(text()).toContain("Approve strategy");
});

// Plan chips and the way to Launch, through the real flow.

const planQuestions = [
  { id: "p1", question: "Do you ship every month?", statement: "They ship." },
  { id: "p2", question: "Are buyers on LinkedIn?", statement: "They are." },
];

function planOverview(
  answers: Record<
    string,
    { answer: "yes" | "no" | "unsure"; note?: string }
  > = {},
): CmoOverview {
  return draft({
    strategy: {
      ...strategy,
      changes: [],
      questions: planQuestions.map((question) => ({
        ...question,
        ...answers[question.id],
      })),
    },
  });
}

function planActions(
  overrides: Partial<OnboardingActions> = {},
  initialAnswers: Record<
    string,
    { answer: "yes" | "no" | "unsure"; note?: string }
  > = {},
) {
  const answers: Record<
    string,
    { answer: "yes" | "no" | "unsure"; note?: string }
  > = { ...initialAnswers };
  return actionsFor({
    answerPlanQuestion: vi.fn(async ({ questionId, answer, note }) => {
      answers[questionId] = { answer, note };
      return planOverview(answers);
    }),
    applyPlanAnswers: vi.fn(async () => ({ overview: null, error: null })),
    ...overrides,
  });
}

const buttonsNamed = (label: string) =>
  [...container.querySelectorAll("button")].filter(
    (element) => element.textContent === label,
  );

it("saves a Yes on a strategy QuestionCard and advances to the next unanswered question", async () => {
  const actions = planActions();
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={planOverview()}
        messages={[]}
        actions={actions}
      />,
    ),
  );
  expect(text()).toContain("1 of 2");
  expect(text()).toContain("Strategy check");
  expect(text()).toContain("Do you ship every month?");
  expect(text()).not.toContain("Are buyers on LinkedIn?");
  await press("Yes");
  expect(actions.answerPlanQuestion).toHaveBeenCalledWith({
    questionId: "p1",
    answer: "yes",
    note: undefined,
  });
  expect(text()).toContain("2 of 2");
  expect(text()).toContain("Are buyers on LinkedIn?");
});

it("round-trips Not sure and lets the owner revisit answers with Change answers", async () => {
  const initial = { p2: { answer: "unsure" as const } };
  const actions = planActions({}, initial);
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={planOverview(initial)}
        messages={[]}
        actions={actions}
      />,
    ),
  );
  expect(text()).toContain("1 of 2");
  expect(text()).toContain("Do you ship every month?");
  await press("Not sure");
  expect(actions.answerPlanQuestion).toHaveBeenCalledWith({
    questionId: "p1",
    answer: "unsure",
    note: undefined,
  });
  // p2 was already answered, so answering p1 finishes directly into the summary card.
  expect(text()).toContain("All 2 questions answered");
  await press("Change answers");
  expect(text()).toContain("1 of 2");
  expect(buttonsNamed("Not sure")[0]?.getAttribute("aria-pressed")).toBe(
    "true",
  );
  await press("Yes");
  expect(text()).toContain("2 of 2");
  expect(text()).toContain("Are buyers on LinkedIn?");
  expect(buttonsNamed("Not sure")[0]?.getAttribute("aria-pressed")).toBe(
    "true",
  );
});

it("updates the plan after a No with details on QuestionCard, and shows it fitting", async () => {
  const fitting = pending();
  const actions = planActions({
    applyPlanAnswers: vi.fn(async () => ({
      overview: null,
      error: await fitting.call(),
    })),
  });
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={planOverview()}
        messages={[]}
        actions={actions}
      />,
    ),
  );
  await press("Add more details");
  typeInto(
    container.querySelector<HTMLInputElement>(
      'input[aria-label="More details"]',
    ),
    "Every week",
  );
  await press("No");
  expect(actions.answerPlanQuestion).toHaveBeenCalledWith({
    questionId: "p1",
    answer: "no",
    note: "Every week",
  });
  expect(text()).toContain("This strategy still shows your old answer.");
  expect(text()).toContain("Update strategy");
  expect(text()).not.toContain("Approve strategy");
  await press("Update strategy");
  expect(actions.applyPlanAnswers).toHaveBeenCalledTimes(1);
  expect(text()).toContain("Fitting your strategy to your answers");
  await act(async () => fitting.answer(null));
});

it("preserves a saved No note on re-tap during Change answers, prefills More details, and drops the old note when switching to Yes", async () => {
  const initial = {
    p1: { answer: "no" as const, note: "Every week" },
    p2: { answer: "yes" as const },
  };
  const actions = planActions({}, initial);
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={planOverview(initial)}
        messages={[]}
        actions={actions}
      />,
    ),
  );
  expect(text()).toContain("All 2 questions answered");

  // Re-tapping No without opening More details preserves the saved note.
  await press("Change answers");
  expect(text()).toContain("1 of 2");
  expect(text()).toContain("Every week");
  await press("No");
  expect(actions.answerPlanQuestion).toHaveBeenLastCalledWith({
    questionId: "p1",
    answer: "no",
    note: "Every week",
  });
  await press("Yes");
  expect(text()).toContain("All 2 questions answered");

  // Opening Add more details prefills the saved note for editing.
  await press("Change answers");
  await press("Add more details");
  const detailsInput = container.querySelector<HTMLInputElement>(
    'input[aria-label="More details"]',
  );
  expect(detailsInput?.value).toBe("Every week");
  typeInto(detailsInput, "Twice a week");
  await press("No");
  expect(actions.answerPlanQuestion).toHaveBeenLastCalledWith({
    questionId: "p1",
    answer: "no",
    note: "Twice a week",
  });
  await press("Yes");
  expect(text()).toContain("All 2 questions answered");

  // Switching from No to Yes without opening More details does not carry the old No note.
  await press("Change answers");
  await press("Yes");
  expect(actions.answerPlanQuestion).toHaveBeenLastCalledWith({
    questionId: "p1",
    answer: "yes",
    note: undefined,
  });
});

it("restores the failed strategy question when saving an edited answer rejects and keeps AdsChoice visible beside questions", async () => {
  const answerPlanQuestion = vi
    .fn()
    .mockRejectedValueOnce(new Error("network failed"));
  const overviewWithQuestionsAndAds = draft({
    strategy: {
      ...strategy,
      changes: [],
      ads: {
        monthly: 0,
        currency: "EUR",
        expect: "20 clicks a month",
        without: "Organic only",
        suggest: { channel: "google_ads", monthly: 400 },
      },
      questions: planQuestions.map((question) => ({
        ...question,
        answer: "yes" as const,
      })),
    },
  });
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={overviewWithQuestionsAndAds}
        messages={[]}
        actions={planActions({ answerPlanQuestion })}
      />,
    ),
  );
  expect(text()).toContain("All 2 questions answered");
  expect(text()).toContain("Do you want ads?");
  await press("Change answers");
  expect(text()).toContain("1 of 2");
  expect(text()).toContain("Do you ship every month?");
  expect(text()).toContain("Do you want ads?");
  await press("No");
  // Save failed, so question 1 is restored instead of leaving the user on question 2.
  expect(text()).toContain("1 of 2");
  expect(text()).toContain("Do you ship every month?");
});

it("never blocks approval on a short month: one line, no number, Approve", async () => {
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={{
          ...planOverview(),
          strategyShort: { planned: 64, promised: 172 },
        }}
        messages={[]}
        actions={planActions()}
      />,
    ),
  );
  expect(text()).not.toContain("promises about");
  expect(text()).not.toContain("Write it again");
  expect(text()).not.toContain("Up to 3 posts");
  expect(text()).toContain("Nothing goes out until you approve.");
  expect(text()).toContain("Approve strategy");
});

it("lets the owner start over with a whole new strategy from Ask for a change", async () => {
  const actions = planActions({
    requestStrategy: vi.fn(async () => ({ overview: null, error: null })),
  });
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={planOverview()}
        messages={[]}
        actions={actions}
      />,
    ),
  );
  await press("Ask for a change");
  await press("Write a new strategy");
  // No note: Core writes a fresh strategy, as for a new hire.
  expect(actions.requestStrategy).toHaveBeenCalledWith(undefined);
  expect(actions.approveStrategy).not.toHaveBeenCalled();
});

it("approves the plan and lands on Launch", async () => {
  const actions = planActions({
    approveStrategy: vi.fn(async () => draft(cmoStrategyVersion(new Date()))),
  });
  await act(async () =>
    root.render(
      <OnboardingFlow
        overview={planOverview()}
        messages={[]}
        actions={actions}
      />,
    ),
  );
  await press("Approve strategy");
  expect(actions.approveStrategy).toHaveBeenCalledTimes(1);
  expect(text()).toContain("One thing, then I start.");
});

// Launch: the celebration shows at once; Go to Today records the finish (flow.tsx).

const active = {
  id: "x",
  provider: "x",
  handle: "acme",
  displayName: "Acme",
  status: "ACTIVE",
  personalProfile: false,
};

it("brings a failed connection's reason into view, below the networks", async () => {
  const scrolled = vi.fn();
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scrolled;
  await act(async () =>
    root.render(
      <LaunchStep
        overview={draft({ ...cmoStrategyVersion(new Date()), channels: [] })}
        onConnect={async () => ({
          url: null,
          error: "Could not start connecting",
        })}
        onConnectAds={async () => ({ url: null, error: null })}
        onGoToday={() => {}}
      />,
    ),
  );
  expect(scrolled).not.toHaveBeenCalled();
  await press("Connect");
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toBe("Could not start connecting");
  expect(scrolled.mock.contexts).toContain(alert);
  Element.prototype.scrollIntoView = original;
});

it("celebrates on Launch without a failure in between, then opens the app on Go to Today", async () => {
  const goToday = vi.fn();
  await act(async () =>
    root.render(
      <LaunchStep
        overview={draft({
          ...cmoStrategyVersion(new Date()),
          channels: [
            active,
            { ...active, id: "li", provider: "linkedin" },
            { ...active, id: "yt", provider: "youtube", status: "PAUSED" },
          ],
          strategy: {
            ...strategy,
            pace: { level: "active", why: "One a day", perWeek: 7 },
            ads: {
              monthly: 200,
              currency: "EUR",
              expect: "Some sales",
              without: "Organic only",
            },
          },
        })}
        onConnect={async () => ({ url: null, error: null })}
        onConnectAds={async () => ({ url: null, error: null })}
        onGoToday={goToday}
      />,
    ),
  );
  expect(text()).not.toContain("is on it.");
  await press("Launch Cuso");
  // Launch calls no server action, so no "Could not launch" shows first.
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(text()).not.toContain("Could not launch");
  expect(text()).toContain("Cuso is on it.");
  expect(text()).toContain("A quick hello from Patrick");
  expect(
    container.querySelector('video[src="/welcome/founder-welcome.mp4"]'),
  ).not.toBeNull();
  expect(
    container.querySelector('a[href="https://cal.com/patricktobler"]'),
  ).not.toBeNull();
  expect(text()).not.toContain("posts a week");
  expect(text()).toContain("€200 a month");
  expect(text()).toContain("posts on your strategy's schedule");
  expect(text()).not.toContain("Nothing posts until");
  expect(text()).toContain("LinkedIn and X");
  expect(text()).not.toContain("Approvals");
  expect(goToday).not.toHaveBeenCalled();
  await press("Change settings");
  expect(text()).toContain("One thing, then I start.");
  await press("Launch Cuso");
  await press("Go to Today");
  expect(goToday).toHaveBeenCalledTimes(1);
});

it("shows the real plan floor and live status box on Launch success while planning, and instant loading on Go to Today", async () => {
  let rejectGoToday!: (error: Error) => void;
  const goToday = vi.fn(
    () =>
      new Promise<void>((_, reject) => {
        rejectGoToday = reject;
      }),
  );
  const exampleOverview = draft({
    ...cmoStrategyVersion(new Date()),
    channels: [active],
    strategy: {
      ...strategy,
      channels: [
        { channel: "x", cadence: "6 a day" },
        { channel: "linkedin", cadence: "1 a day" },
      ],
      monthWriter: { state: "examples", attempts: 0 },
    },
    production: {
      state: "planning",
      ready: 0,
      total: 6,
      written: 0,
      pictured: 0,
      needPictures: 0,
      finishedAt: null,
      pillars: null,
      level: "all_in",
      beyondPlan: [],
      parkedForChannel: [],
      withoutPicture: [],
      retryAt: null,
      writerFailed: false,
      floor: null,
    },
  });
  await act(async () =>
    root.render(
      <LaunchStep
        overview={exampleOverview}
        onConnect={async () => ({ url: null, error: null })}
        onConnectAds={async () => ({ url: null, error: null })}
        onGoToday={goToday}
      />,
    ),
  );
  await press("Launch Cuso");
  expect(text()).toContain("Cuso is on it.");
  expect(text()).not.toContain("6 posts and ads");
  expect(text()).toMatch(/At least \d+ posts \(planning now\)/);
  expect(text()).toContain("Planning your month, topic by topic");
  expect(container.querySelector('[role="progressbar"]')).not.toBeNull();

  // Clicking Go to Today immediately disables the button with loading text.
  const goButton = [...container.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Go to Today"),
  );
  expect(goButton).toBeDefined();
  await act(async () => goButton?.click());
  expect(goToday).toHaveBeenCalledTimes(1);
  expect(goButton?.disabled).toBe(true);
  expect(goButton?.textContent).toContain("Opening Today…");

  // If finishAccounts rejects with a real error, button resets and shows alert.
  await act(async () => rejectGoToday(new Error("Network offline")));
  expect(goButton?.disabled).toBe(false);
  expect(goButton?.textContent).toContain("Go to Today");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not open Today",
  );
});

it("shows stopped status instead of planning now on Launch when Core's writer stopped", async () => {
  const stoppedOverview = draft({
    ...cmoStrategyVersion(new Date()),
    channels: [active],
    strategy: {
      ...strategy,
      channels: [
        { channel: "x", cadence: "6 a day" },
        { channel: "linkedin", cadence: "1 a day" },
      ],
      monthWriter: { state: "examples", attempts: 3 },
    },
    production: {
      state: "stuck",
      ready: 0,
      total: 6,
      written: 0,
      pictured: 0,
      needPictures: 0,
      finishedAt: null,
      pillars: null,
      level: "all_in",
      beyondPlan: [],
      parkedForChannel: [],
      withoutPicture: [],
      retryAt: null,
      writerFailed: true,
      floor: { promised: 128, made: 0 },
    },
  });
  await act(async () =>
    root.render(
      <LaunchStep
        overview={stoppedOverview}
        onConnect={async () => ({ url: null, error: null })}
        onConnectAds={async () => ({ url: null, error: null })}
        onGoToday={() => {}}
      />,
    ),
  );
  await press("Launch Cuso");
  expect(text()).toContain("Month planning stopped.");
  expect(text()).not.toContain("Cuso is on it.");
  expect(text()).not.toContain("makes your month now");
  expect(text()).toContain("couldn't finish planning your month yet");
  expect(text()).toContain("At least 128 posts (stopped)");
  expect(text()).not.toContain("(planning now)");
  expect(text()).toContain("Month planning stopped");
  expect(text()).toContain("Our team has been told");
});

it("shows paused Launch heading, intro, status box, and summary when billing is past due or out of credits", async () => {
  const pastDueOverview = draft({
    ...cmoStrategyVersion(new Date()),
    subscriptionActive: false,
    billing: cmoBilling({ status: "past_due" }),
    channels: [active],
    strategy: {
      ...strategy,
      channels: [
        { channel: "x", cadence: "4 a day" },
        { channel: "linkedin", cadence: "4 a week" },
      ],
      monthWriter: { state: "examples", attempts: 0 },
    },
    production: {
      state: "waiting",
      ready: 0,
      total: 6,
      written: 0,
      pictured: 0,
      needPictures: 0,
      finishedAt: null,
      pillars: null,
      level: "all_in",
      beyondPlan: [],
      parkedForChannel: [],
      withoutPicture: [],
      retryAt: null,
      writerFailed: false,
      floor: { promised: 128, made: 0 },
    },
  });
  await act(async () =>
    root.render(
      <LaunchStep
        overview={pastDueOverview}
        onConnect={async () => ({ url: null, error: null })}
        onConnectAds={async () => ({ url: null, error: null })}
        onGoToday={() => {}}
      />,
    ),
  );
  await press("Launch Cuso");
  expect(text()).toContain("Cuso is paused.");
  expect(text()).toContain("last payment failed");
  expect(text()).toContain("Payment failed");
  expect(text()).toContain("At least 128 posts (paused)");
  expect(text()).not.toContain("Cuso is on it.");
  expect(text()).not.toContain("makes your month now");
  expect(text()).not.toContain("(planning now)");

  // Out-of-credits with active subscription pauses new generation while noting scheduled posts can still go out.
  const noCreditsOverview = draft({
    ...pastDueOverview,
    subscriptionActive: true,
    billing: cmoBilling({ status: "active", availableCredits: 0 }),
  });
  await act(async () =>
    root.render(
      <LaunchStep
        overview={noCreditsOverview}
        onConnect={async () => ({ url: null, error: null })}
        onConnectAds={async () => ({ url: null, error: null })}
        onGoToday={() => {}}
      />,
    ),
  );
  expect(text()).toContain("Cuso is paused.");
  expect(text()).toContain("Out of credits");
  expect(text()).toContain("new planning and post generation wait");
  expect(text()).toContain("Already-scheduled posts can still go out.");
  expect(text()).not.toContain("planning and posting are paused");
  expect(text()).toContain("At least 128 posts (paused)");
  expect(text()).not.toContain("makes your month now");
  expect(text()).not.toContain("(planning now)");
});

it("shows waiting for strategy on Launch when a non-example strategy snapshot is unapproved and waiting", async () => {
  const unapprovedOverview = draft({
    ...cmoStrategyVersion(null),
    approvedStrategy: null,
    channels: [active],
    production: {
      state: "waiting",
      ready: 0,
      total: 10,
      written: 0,
      pictured: 0,
      needPictures: 0,
      finishedAt: null,
      pillars: null,
      level: "all_in",
      beyondPlan: [],
      parkedForChannel: [],
      withoutPicture: [],
      retryAt: null,
      writerFailed: false,
      floor: null,
    },
  });
  await act(async () =>
    root.render(
      <LaunchStep
        overview={unapprovedOverview}
        onConnect={async () => ({ url: null, error: null })}
        onConnectAds={async () => ({ url: null, error: null })}
        onGoToday={() => {}}
      />,
    ),
  );
  await press("Launch Cuso");
  expect(text()).toContain("Cuso is waiting for your strategy.");
  expect(text()).toContain("Waiting for approval");
  expect(text()).toContain("10 posts and ads (waiting for approval)");
  expect(text()).not.toContain("Cuso is on it.");
  expect(text()).not.toContain("makes your month now");
});

it("shows a connected handle that already starts with @ once", async () => {
  await act(async () =>
    root.render(
      <LaunchStep
        overview={draft({
          ...cmoStrategyVersion(new Date()),
          channels: [{ ...active, handle: "@test_channel" }],
        })}
        onConnect={async () => ({ url: null, error: null })}
        onConnectAds={async () => ({ url: null, error: null })}
        onGoToday={() => {}}
      />,
    ),
  );
  expect(container.querySelector(".ob-connected")?.textContent).toBe(
    "@test_channel",
  );
});

it("tells the owner what Core cut when Cuso could not fill the month", async () => {
  await act(async () =>
    root.render(
      <PlanStep
        overview={draft({
          viewerCanApprove: true,
          strategy: {
            ...strategy,
            fitted: ["YouTube: 1 a day instead of 7 Shorts a day."],
          },
        })}
        phase="review"
        onRequest={async () => null}
        onSetAds={async () => null}
        onAnswer={noop}
        onUpdate={async () => null}
        onApprove={noop}
      />,
    ),
  );
  expect(text()).toContain("Less than Cuso planned");
  expect(text()).toContain("YouTube: 1 a day instead of 7 Shorts a day.");
});

it("keeps a pending correction visible on Your look and Profiles across close and reopen when Marketing today is absent", async () => {
  const withoutMarketingToday = {
    ...brain,
    marketingToday: undefined,
    channels: [{ name: "LinkedIn", url: "https://linkedin.com/company/acme" }],
    profile: {
      offer: { answer: "Rockets for founders", findings: [] },
    },
  };
  let currentOverview = draft({
    brandBrainConfirmedAt: null,
    strategy: null,
    brandBrain: withoutMarketingToday,
    brandVisual: {
      logoUrl: null,
      colors: ["#112233", "#ff51ff"],
      fonts: ["PP Mori"],
      siteName: "Acme",
      designMdUrl: null,
      images: [],
    },
  });
  const onFix = vi.fn(async (section: string, note: string) => {
    currentOverview = {
      ...currentOverview,
      brandBrain: {
        ...withoutMarketingToday,
        profile: {
          ...withoutMarketingToday.profile,
          [section]: {
            answer: "Existing marketing",
            findings: [],
            fix: { note, at: "2026-11-30T00:00:00Z", fixed: false },
          },
        },
      },
    };
    return null;
  });
  const renderBrand = async () => {
    await act(async () =>
      root.render(
        <BrandStep
          overview={currentOverview}
          messages={[]}
          onCorrect={noop}
          onFix={onFix}
          onSave={noop}
          onAnswer={noop}
          onApprove={async () => null}
        />,
      ),
    );
  };
  const tileNamed = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("button.ob-tile")].find(
      (candidate) => candidate.textContent?.startsWith(label),
    );

  await renderBrand();
  expect(tileNamed("Marketing today")).toBeUndefined();

  // Fix on "Your look" (no dedicated BrandSectionKey).
  await act(async () => tileNamed("Your look")?.click());
  typeInto(
    container.querySelector<HTMLInputElement>("#ob-tell"),
    "Use navy blue instead of pink",
  );
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>("aside button")]
      .find((candidate) => candidate.textContent === "Send")
      ?.click(),
  );
  await renderBrand();
  expect(onFix).toHaveBeenCalledWith(
    "marketing",
    "Use navy blue instead of pink",
  );
  expect(
    tileNamed("Your look")?.querySelector(".ob-tile-pending")?.textContent,
  ).toBe("Your fix is waiting for Cuso");
  expect(container.querySelector("aside")?.textContent).toContain(
    "Cuso will fix this and update your strategy.",
  );

  // Close and reopen "Your look": both the collapsed tile badge and drawer note remain.
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('aside button[aria-label="Close"]')
      ?.click(),
  );
  expect(container.querySelector("aside")).toBeNull();
  expect(
    tileNamed("Your look")?.querySelector(".ob-tile-pending")?.textContent,
  ).toBe("Your fix is waiting for Cuso");

  await act(async () => tileNamed("Your look")?.click());
  expect(container.querySelector("aside")?.textContent).toContain(
    "Cuso will fix this and update your strategy.",
  );

  // Same for "Profiles" when closed and reopened.
  await act(async () => tileNamed("Profiles")?.click());
  typeInto(
    container.querySelector<HTMLInputElement>("#ob-tell"),
    "Add our YouTube channel too",
  );
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>("aside button")]
      .find((candidate) => candidate.textContent === "Send")
      ?.click(),
  );
  await renderBrand();
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('aside button[aria-label="Close"]')
      ?.click(),
  );
  expect(
    tileNamed("Profiles")?.querySelector(".ob-tile-pending")?.textContent,
  ).toBe("Your fix is waiting for Cuso");
  await act(async () => tileNamed("Profiles")?.click());
  expect(container.querySelector("aside")?.textContent).toContain(
    "Cuso will fix this and update your strategy.",
  );
});

it("keeps a refused Brand correction editable with an alert instead of showing Sent", async () => {
  const overview = draft({
    brandBrainConfirmedAt: null,
    strategy: null,
    brandBrain: {
      ...brain,
      marketingToday: undefined,
      profile: { offer: { answer: "Rockets for founders", findings: [] } },
    },
    brandVisual: {
      logoUrl: null,
      colors: ["#112233"],
      fonts: ["PP Mori"],
      siteName: "Acme",
      designMdUrl: null,
      images: [],
    },
  });
  const onFix = vi.fn(async () => "Could not save that fix right now.");
  await act(async () =>
    root.render(
      <BrandStep
        overview={overview}
        messages={[]}
        onCorrect={noop}
        onFix={onFix}
        onSave={noop}
        onAnswer={noop}
        onApprove={async () => null}
      />,
    ),
  );
  const lookTile = [
    ...container.querySelectorAll<HTMLButtonElement>("button.ob-tile"),
  ].find((candidate) => candidate.textContent?.startsWith("Your look"));
  await act(async () => lookTile?.click());
  typeInto(
    container.querySelector<HTMLInputElement>("#ob-tell"),
    "Use navy instead of purple",
  );
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>("aside button")]
      .find((candidate) => candidate.textContent === "Send")
      ?.click(),
  );

  expect(onFix).toHaveBeenCalledWith("marketing", "Use navy instead of purple");
  const input = container.querySelector<HTMLInputElement>("#ob-tell");
  expect(input).not.toBeNull();
  expect(input?.value).toBe("Use navy instead of purple");
  expect(container.querySelector("aside .bp-sent")).toBeNull();
  expect(container.querySelector('aside [role="alert"]')?.textContent).toBe(
    "Could not save that fix right now.",
  );
  expect(lookTile?.querySelector(".ob-tile-pending")).toBeNull();
});

it("keeps a completed Your look fix cleared during a later Profiles fix and preserves tile ownership across refresh", async () => {
  let fix: { at: string; fixed: boolean; note: string } | undefined;
  const overviewFor = () =>
    draft({
      brandBrainConfirmedAt: null,
      strategy: null,
      brandBrain: {
        ...brain,
        channels: [{ name: "LinkedIn", url: "https://example.test/brand" }],
        profile: {
          offer: { answer: "Rockets", findings: [] },
          marketing: { answer: "Social", findings: [], fix },
        },
      },
      brandVisual: {
        logoUrl: null,
        colors: ["#112233"],
        fonts: ["PP Mori"],
        siteName: "Acme",
        designMdUrl: null,
        images: [],
      },
    });
  const renderBrand = async () => {
    await act(async () =>
      root.render(
        <BrandStep
          overview={overviewFor()}
          messages={[]}
          onCorrect={noop}
          onFix={async () => null}
          onSave={noop}
          onAnswer={noop}
          onApprove={async () => null}
        />,
      ),
    );
  };
  const tile = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("button.ob-tile")].find(
      (candidate) => candidate.textContent?.startsWith(name),
    );
  const ask = async (name: string, note: string) => {
    await act(async () => tile(name)?.click());
    typeInto(container.querySelector<HTMLInputElement>("#ob-tell"), note);
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>("aside button")]
        .find((candidate) => candidate.textContent === "Send")
        ?.click(),
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('aside button[aria-label="Close"]')
        ?.click(),
    );
  };

  await renderBrand();
  await ask("Your look", "Use navy");
  fix = { at: "2026-11-30T01:00:00Z", fixed: false, note: "Use navy" };
  await renderBrand();
  expect(tile("Your look")?.querySelector(".ob-tile-pending")).toBeTruthy();
  expect(tile("Profiles")?.querySelector(".ob-tile-pending")).toBeNull();

  // Simulating a browser refresh keeps the open badge on Your look, not Profiles.
  await act(async () => root.unmount());
  root = createRoot(container);
  await renderBrand();
  expect(tile("Your look")?.querySelector(".ob-tile-pending")).toBeTruthy();
  expect(tile("Profiles")?.querySelector(".ob-tile-pending")).toBeNull();

  // Completing the Your look fix retires its association.
  fix = { at: "2026-11-30T01:00:00Z", fixed: true, note: "Use navy" };
  await renderBrand();
  expect(tile("Your look")?.querySelector(".ob-tile-pending")).toBeNull();

  // A later Profiles correction must not resurrect Your look's cleared badge.
  await ask("Profiles", "Use our new handle");
  fix = {
    at: "2026-11-30T02:00:00Z",
    fixed: false,
    note: "Use our new handle",
  };
  await renderBrand();
  expect(tile("Profiles")?.querySelector(".ob-tile-pending")).toBeTruthy();
  expect(tile("Your look")?.querySelector(".ob-tile-pending")).toBeNull();
});

it("persists retirement and binds fix.at so a completed Your look fix cannot reclaim a later Profiles fix with overlapping text after refresh", async () => {
  let fix: { at: string; fixed: boolean; note: string } | undefined;
  const overviewFor = () =>
    draft({
      brandBrainConfirmedAt: null,
      strategy: null,
      brandBrain: {
        ...brain,
        channels: [{ name: "LinkedIn", url: "https://example.test/brand" }],
        profile: {
          offer: { answer: "Rockets", findings: [] },
          marketing: { answer: "Social", findings: [], fix },
        },
      },
      brandVisual: {
        logoUrl: null,
        colors: ["#112233"],
        fonts: ["PP Mori"],
        siteName: "Acme",
        designMdUrl: null,
        images: [],
      },
    });
  const renderBrand = async () => {
    await act(async () =>
      root.render(
        <BrandStep
          overview={overviewFor()}
          messages={[]}
          onCorrect={noop}
          onFix={async () => null}
          onSave={noop}
          onAnswer={noop}
          onApprove={async () => null}
        />,
      ),
    );
  };
  const tile = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("button.ob-tile")].find(
      (candidate) => candidate.textContent?.startsWith(name),
    );

  await renderBrand();
  await act(async () => tile("Your look")?.click());
  typeInto(container.querySelector<HTMLInputElement>("#ob-tell"), "Use navy");
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>("aside button")]
      .find((candidate) => candidate.textContent === "Send")
      ?.click(),
  );
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('aside button[aria-label="Close"]')
      ?.click(),
  );

  fix = { at: "2026-11-30T01:00:00Z", fixed: false, note: "Use navy" };
  await renderBrand();
  expect(tile("Your look")?.querySelector(".ob-tile-pending")).toBeTruthy();

  // Completing the fix clears the badge and retires the sessionStorage entry.
  fix = { ...fix, fixed: true };
  await renderBrand();
  expect(tile("Your look")?.querySelector(".ob-tile-pending")).toBeNull();
  expect(
    window.sessionStorage.getItem(
      `cmo:brand-pending-fixes:${overviewFor().projectId}`,
    ),
  ).toBeNull();

  // Another session submits an open Profiles fix whose text contains "Use navy".
  fix = {
    at: "2026-11-30T02:00:00Z",
    fixed: false,
    note: "Use navy in the LinkedIn profile banner",
  };
  await act(async () => root.unmount());
  root = createRoot(container);
  await renderBrand();

  expect(tile("Your look")?.querySelector(".ob-tile-pending")).toBeNull();
  expect(tile("Profiles")?.querySelector(".ob-tile-pending")).toBeTruthy();
});

it("shows both desktop and mobile homepage captures in Brand gallery while site index is pending", async () => {
  const overviewWithHomepageOnly = draft({
    brandBrainConfirmedAt: null,
    strategy: null,
    brandMedia: {
      capturedAt: "2026-10-05T09:02:00Z",
      pages: [
        {
          url: "/home-desktop.jpg",
          fileId: null,
          pageUrl: "https://acme.io",
          label: "Home",
          device: "desktop",
          fullUrl: null,
        },
        {
          url: "/home-mobile.jpg",
          fileId: null,
          pageUrl: "https://acme.io",
          label: "Home",
          device: "mobile",
          fullUrl: null,
        },
      ],
      sections: [],
      competitors: [],
      pictures: [],
      logos: { logo: null, dark: null, mark: null },
    },
  });
  await act(async () =>
    root.render(
      <BrandStep
        overview={overviewWithHomepageOnly}
        messages={[]}
        onCorrect={noop}
        onSave={noop}
        onAnswer={noop}
        onApprove={async () => null}
      />,
    ),
  );
  const gallery = container.querySelector(".ob-found");
  expect(gallery).not.toBeNull();
  expect(
    gallery?.querySelector('img[src="/home-desktop.jpg"][alt="Home page"]'),
  ).not.toBeNull();
  expect(
    gallery?.querySelector(
      'img[src="/home-mobile.jpg"][alt="Home page on a phone"]',
    ),
  ).not.toBeNull();
});
