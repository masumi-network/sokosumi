"use client";

import "./onboarding.css";

import type {
  CmoBrandMedia,
  CmoOverview,
  CmoSubscriptionPlan,
} from "@sokosumi/core-client";
import { usePreloadWhenIdle } from "@sokosumi/lazy-chunk";
import { useCallback, useMemo, useRef, useState } from "react";
import { useAnalytics } from "../../hooks/effects/use-analytics";
import { useAutoRequestStrategy } from "../../hooks/effects/use-auto-request-strategy";
import { useEventListener } from "../../hooks/effects/use-event-listener";
import { useInterval } from "../../hooks/effects/use-interval";
import { useOnboardingReturnNotice } from "../../hooks/effects/use-onboarding-return-notice";
import { useOnboardingStepScroll } from "../../hooks/effects/use-onboarding-step-scroll";
import { commonEvents, withEvents } from "../../lib/analytics";
import type { CusoMessage } from "../../lib/chat-messages";
import { cusoSubscribed } from "../../lib/cuso-subscribed";
import type { GoogleSource } from "../../lib/google-setup";
import type { SkippedStep } from "../../lib/skipped-steps";
import { cusoPath } from "../../lib/views";
import { AccountMenu } from "../account-menu";
import { preloadCmoApp } from "../app/cmo-app-entry";
import { subscribeOffer } from "../app/paused";
import { hostOf } from "../brand-profile";
import { GoogleSetupDialog } from "../google-connections";
import { StartOver } from "../start-over";
import { skipOffer, topUpOffer } from "../top-up";
import { type AnswerInput, type OnboardingActions } from "./actions";
import { BrandStep } from "./brand-step";
import { CheckoutStep } from "./checkout-step";
import { LaunchStep } from "./launch-step";
import { PlanStep } from "./plan-step";
import { SiteStep } from "./site-step";
import { SpendingStep } from "./spending-step";
import { type OnboardingStep, onboardingStep, STEPS, stepIndex } from "./step";
import { StepMarkers } from "./step-markers";

/** Stable, like `preloadCmoApp`: `usePreloadWhenIdle` runs again when its `load` changes. */
const noPreload = () => undefined;

/** The steps the founder can open again once past them; Site only leads to Brand. */
function canRevisit(step: OnboardingStep, overview: CmoOverview): boolean {
  if (step === "spending") return overview.viewerCanApprove;
  if (step === "brand") return overview.brandBrain !== null;
  return step === "plan" && overview.strategy !== null;
}

const POLL_MS = 2_500;
/**
 * A hidden tab still checks in while hiring runs, so coming back shows where
 * Cuso is now. Once hired it does not: each poll renews the session, which
 * would count as opening CMO (the recovery emails read that).
 */
const HIDDEN_POLL_MS = 20_000;

interface OnboardingFlowProps {
  overview: CmoOverview;
  messages: CusoMessage[];
  /** What this person skipped in hiring, from CMO's cookie. */
  skipped?: SkippedStep[];
  /** The CMO plans the checkout step offers; empty when Core could not read them. */
  plans?: CmoSubscriptionPlan[];
  /** This page is Polar's return after a payment. */
  returnedFromCheckout?: boolean;
  googleSetup?: { error: string | null; initial?: GoogleSource[] } | null;
  actions: OnboardingActions;
}

/**
 * CMO's first run: six full-screen steps from Cuso reading the site to
 * paying for and launching him. The chat becomes home once the founder
 * starts.
 */
export function OnboardingFlow({
  overview: initialOverview,
  messages: initialMessages,
  skipped: initialSkipped = [],
  plans = [],
  returnedFromCheckout = false,
  googleSetup,
  actions: untracked,
}: OnboardingFlowProps) {
  const actions = useMemo(
    () => withEvents(untracked, commonEvents("onboarding")),
    [untracked],
  );
  const [googleOpen, setGoogleOpen] = useState(Boolean(googleSetup));
  const [overview, setOverview] = useState(initialOverview);
  useAnalytics(overview);
  const [messages, setMessages] = useState(initialMessages);
  const [skipped, setSkipped] = useState(initialSkipped);
  // Back from Polar, until the payment shows or the person says they did not pay.
  const [adLimit, setAdLimit] = useState<number>();
  const [confirming, setConfirming] = useState(returnedFromCheckout);
  // A finished step opened again from the markers.
  const [viewing, setViewing] = useState<OnboardingStep | null>(null);
  // Brand gallery loaded on demand when revisiting Brand after confirmation
  // (once confirmed, Core omits brandMedia from routine overview reads).
  const [loadedBrandMedia, setLoadedBrandMedia] =
    useState<CmoBrandMedia | null>(initialOverview.brandMedia);
  const [gallery, setGallery] = useState<"idle" | "loading" | "failed">("idle");
  async function loadGallery() {
    if (
      !actions.loadBrandMedia ||
      gallery === "loading" ||
      overview.brandMedia ||
      loadedBrandMedia
    )
      return;
    setGallery("loading");
    try {
      setLoadedBrandMedia(await actions.loadBrandMedia());
      setGallery("idle");
    } catch {
      setGallery("failed");
    }
  }
  if (overview.brandMedia && overview.brandMedia !== loadedBrandMedia) {
    setLoadedBrandMedia(overview.brandMedia);
  }
  const brandOverview =
    overview.brandMedia || !loadedBrandMedia
      ? overview
      : { ...overview, brandMedia: loadedBrandMedia };
  // Launch celebration screen: hides the onboarding footer and destructive reset.
  const [launchCelebrating, setLaunchCelebrating] = useState(false);
  // Why a connection came back without an account, read before the query goes.
  const returnNotice = useOnboardingReturnNotice(
    confirming,
    overview.projectId,
  );

  // A manual payment check and a poll may finish in either order. Once paid,
  // an older pending response must not reopen the checkout.
  const paymentConfirmed = useRef(false);
  const refresh = useCallback(async () => {
    const state = await actions.loadState().catch(() => null);
    if (!state?.overview) return false;
    if (confirming && paymentConfirmed.current) return true;
    if (confirming && state.overview.onboardingStep !== "checkout") {
      paymentConfirmed.current = true;
      // Paid with an account already connected (the old order): hiring is
      // over, so the page loads again as the app, on the chat.
      if (state.overview.onboardingStep === "done") {
        window.location.assign(cusoPath("today", state.overview.projectId));
        return true;
      }
      // Paid: on to the accounts and Launch, without Polar's return address.
      setConfirming(false);
    }
    setOverview(state.overview);
    setMessages(state.messages);
    return true;
  }, [actions, confirming]);

  const lastPollAt = useRef(0);
  /** Poll onboarding progress at a slower cadence while hidden and catch up on return. */
  function poll() {
    const now = Date.now();
    const visible = document.visibilityState === "visible";
    if (
      !visible &&
      (overview.onboardingStep === "done" ||
        now - lastPollAt.current < HIDDEN_POLL_MS)
    )
      return;
    lastPollAt.current = now;
    void refresh();
  }
  useInterval(poll, POLL_MS, {
    onStart: () => {
      lastPollAt.current = Date.now();
    },
    resetKey: refresh,
  });
  useEventListener("document", "visibilitychange", poll);

  const position = onboardingStep(overview, skipped, {
    returnedFromCheckout: confirming,
  });
  const derived = position.step;
  // A Site that finishes in this session stays on screen, done, until the
  // founder moves on: jumping ahead hid everything Cuso just did. Set while
  // rendering, so the Brand step never flashes in between.
  const [previous, setPrevious] = useState(derived);
  const [heldSite, setHeldSite] = useState(false);
  if (previous !== derived) {
    setPrevious(derived);
    setHeldSite(
      previous === "site" && (derived === "brand" || derived === "plan"),
    );
  }
  const reached = stepIndex(derived);
  const revisiting =
    viewing !== null &&
    canRevisit(viewing, overview) &&
    stepIndex(viewing) < reached;
  const step: OnboardingStep =
    revisiting && viewing ? viewing : heldSite ? "site" : derived;
  const [prevStep, setPrevStep] = useState(step);
  if (prevStep !== step) {
    setPrevStep(step);
    if (step !== "launch" && launchCelebrating) {
      setLaunchCelebrating(false);
    }
  }
  const current = stepIndex(step);
  useOnboardingStepScroll(step);
  // Launch leads into the app: warm it while the founder connects an account.
  usePreloadWhenIdle(step === "launch" ? preloadCmoApp : noPreload);

  // A finished step opened again leads forward to where the founder was.
  const ahead = revisiting
    ? {
        label: STEPS[reached]?.label ?? "",
        onClick: () => setViewing(null),
      }
    : undefined;

  // Asked for the plan this session: it is being written, even before Core
  // reports the work, so the button is not offered a second time.
  const [planRequested, setPlanRequested] = useState(false);
  const [autoPlanRefusal, setAutoPlanRefusal] = useState<string | null>(null);
  const autoStrategyAttemptedRef = useRef<string | null>(null);
  const strategyStarted =
    overview.work?.kind === "strategy" || Boolean(overview.strategy);
  if (planRequested && strategyStarted) {
    setPlanRequested(false);
  }
  if (autoPlanRefusal && strategyStarted) {
    setAutoPlanRefusal(null);
  }
  const starting =
    planRequested &&
    !strategyStarted &&
    position.step === "plan" &&
    position.phase === "writing-needed";
  const planPhase =
    position.step === "plan" && step === derived
      ? starting
        ? "planning"
        : position.phase
      : "review";

  /** Keeps the overview a call brought back; its error, if any, is the answer. */
  const settle = (result: {
    overview: CmoOverview | null;
    error: string | null;
  }) => {
    if (result.overview) setOverview(result.overview);
    return result.error;
  };
  const request = async (note?: string) => {
    setPlanRequested(true);
    setAutoPlanRefusal(null);
    try {
      const refused = settle(await actions.requestStrategy(note));
      if (refused) setPlanRequested(false);
      return refused;
    } catch (error) {
      setPlanRequested(false);
      throw error;
    }
  };
  const shouldAutoRequestStrategy =
    step === "plan" &&
    position.step === "plan" &&
    position.phase === "writing-needed" &&
    !planRequested &&
    !strategyStarted;
  useAutoRequestStrategy(
    shouldAutoRequestStrategy,
    overview.projectId,
    autoStrategyAttemptedRef,
    () => {
      void request()
        .then((refused) => {
          if (refused) setAutoPlanRefusal(refused);
        })
        .catch(() => {
          setAutoPlanRefusal("That didn't go through. Try again in a moment.");
        });
    },
  );
  const answerBrand = async (input: AnswerInput) => {
    setOverview(await actions.answerBrandQuestion(input));
  };
  const topUp = topUpOffer(overview, actions.startTopUp);
  // A tester continues without a subscription; the refresh moves the
  // wizard on once Core counts his Tester credits.
  const skip = skipOffer(overview, async () => {
    const { error } = await actions.skipSubscription();
    if (!error) await refresh();
    return error;
  });
  // A Cuso with Tester credits can run out before his plan: the
  // monthly plans, cheapest first, as in the app (Polar lets him switch).
  const subscribe = subscribeOffer(overview, () =>
    actions.startPlanCheckout("month"),
  );

  return (
    <div className="ob">
      <main className="ob-main" key={step}>
        {step === "site" ? (
          <SiteStep
            overview={overview}
            messages={messages}
            phase={position.step === "site" ? position.phase : "asking"}
            next={derived === "plan" ? "plan" : "brand"}
            finished={derived !== "site"}
            skipped={skipped.includes("questions")}
            onAnswer={(questionId, answer, note) =>
              answerBrand({ questionId, answer, note })
            }
            onSkip={async () => {
              setOverview(await actions.skipBrandQuestions());
              setSkipped((current) => [
                ...new Set([...current, "questions" as const]),
              ]);
            }}
            onContinue={() => setHeldSite(false)}
            onRetry={async () => {
              const result = await actions.retryLearning();
              setOverview(result.overview);
              return result.error;
            }}
            onReply={async (text) => {
              await actions.sendMessage(text);
              await refresh();
            }}
            topUp={topUp}
            subscribe={subscribe}
            skip={skip}
          />
        ) : step === "brand" ? (
          <BrandStep
            overview={brandOverview}
            galleryStatus={
              gallery === "loading" ? (
                <p className="note" role="status">
                  Loading pictures from your site…
                </p>
              ) : gallery === "failed" ? (
                <div className="alert" role="alert">
                  I couldn't load the pictures from your site.{" "}
                  <button
                    type="button"
                    className="button button-small"
                    onClick={loadGallery}
                  >
                    Try again
                  </button>
                </div>
              ) : null
            }
            messages={messages}
            ahead={ahead}
            competitors={actions.competitors}
            onCorrect={async (text) => {
              await actions.sendMessage(text);
              await refresh();
            }}
            onFix={async (section, note) => {
              const refused = await actions.fixBrandSection(section, note);
              await refresh();
              return refused;
            }}
            onSave={async (brandBrain) => {
              setOverview(await actions.saveBrandBrain(brandBrain));
            }}
            onAnswer={(questionId, answer, note) =>
              answerBrand({ questionId, answer, note })
            }
            onApprove={async () => {
              const confirmed = await actions.approveBrandBrain();
              setOverview(confirmed);
              // Core runs one turn per bot and starts the plan itself when
              // the research turn ends, so asking while it still wraps up
              // would only be refused: the Plan step waits for the hand-off.
              if (
                confirmed.work?.kind === "research" &&
                confirmed.work.status === "running"
              ) {
                setViewing(null);
                return null;
              }
              autoStrategyAttemptedRef.current = overview.projectId;
              // Cuso starts the plan when the research ends, so it is often
              // written or under way: asking again hands back the one he is
              // writing. A no is already Core's to fix on its section.
              const refused = overview.strategy ? null : await request();
              if (refused) setAutoPlanRefusal(refused);
              if (!refused) setViewing(null);
              return refused;
            }}
            topUp={topUp}
            subscribe={subscribe}
            skip={skip}
          />
        ) : step === "plan" ? (
          <PlanStep
            overview={overview}
            phase={planPhase}
            starting={starting}
            initialRefusal={autoPlanRefusal}
            ahead={ahead}
            onRequest={request}
            onSetAds={async (monthly, currency) =>
              settle(await actions.setAdBudget(monthly, currency))
            }
            onAnswer={async (questionId, answer, note) => {
              setOverview(
                await actions.answerPlanQuestion({ questionId, answer, note }),
              );
            }}
            onUpdate={async () => settle(await actions.applyPlanAnswers())}
            onApprove={async () => {
              const next = await actions.approveStrategy();
              // Already subscribed and connected (for example after an admin
              // in-place restart): skip Subscribe and Launch straight to Today.
              if (next.onboardingStep === "done" && next.channels.length > 0) {
                window.location.assign(cusoPath("today", next.projectId));
                return;
              }
              setOverview(next);
              // Approving opens Subscribe, or Launch with Tester credits.
              // Offer optional Google Ads setup first, without delaying checkout or Launch.
              setViewing(
                actions.managedGoogleAds && next.viewerCanApprove
                  ? "spending"
                  : null,
              );
            }}
            onShare={actions.shareStrategy}
            topUp={topUp}
            subscribe={subscribe}
            skip={skip}
          />
        ) : step === "spending" ? (
          <SpendingStep
            onLimit={setAdLimit}
            overview={overview}
            managedGoogleAds={actions.managedGoogleAds}
            onContinue={() => setViewing(null)}
            next={derived === "checkout" ? "Subscribe" : "Launch"}
          />
        ) : step === "checkout" ? (
          <CheckoutStep
            allowAdBudget={Boolean(
              overview.viewerCanApprove && actions.managedGoogleAds,
            )}
            adLimit={adLimit}
            plans={plans}
            phase={position.step === "checkout" ? position.phase : "choosing"}
            strategy={overview.approvedStrategy ?? overview.strategy}
            onCheckout={actions.startPlanCheckout}
            skip={skip}
            vipFreeMonth={overview.billing.vipFreeMonth === true}
            onCheckPayment={refresh}
            onShowPlans={() => setConfirming(false)}
          />
        ) : (
          <LaunchStep
            setChannelMode={actions.setChannelMode}
            onChange={setOverview}
            overview={overview}
            onConnect={actions.connectChannel}
            onConnectAds={actions.connectAds}
            onManageGoogle={
              overview.viewerCanApprove && actions.managedGoogleAds
                ? () => setViewing("spending")
                : undefined
            }
            onConnectMeasurement={(provider) =>
              actions.connectMeasurement(provider, "launch")
            }
            notice={returnNotice}
            onCelebratingChange={setLaunchCelebrating}
            // Core is done at the first connection, so the celebration is
            // client-only. Go to Today records the finish in a cookie, and a
            // cookie written in a server action re-renders the page into the
            // app; its redirect is no failure to show.
            onGoToday={async () => {
              await actions.finishAccounts();
            }}
          />
        )}
      </main>
      <GoogleSetupDialog
        open={googleOpen}
        onClose={() => setGoogleOpen(false)}
        sources={overview.measurement}
        measureError={googleSetup?.error ?? null}
        initial={googleSetup?.initial}
        onConnect={(provider, alsoSearchConsole, audit) =>
          actions.connectMeasurement(
            provider,
            "research",
            alsoSearchConsole,
            ...(audit ? ([audit] as const) : []),
          )
        }
      />
      {launchCelebrating ? null : (
        <footer className="ob-foot">
          <StepMarkers
            current={current}
            reached={reached}
            open={(index) => {
              const target = STEPS[index];
              if (
                !target ||
                (target.id === "spending" && !actions.managedGoogleAds)
              )
                return null;
              if (index === reached) {
                return () => {
                  setViewing(null);
                  setHeldSite(false);
                };
              }
              return index < reached && canRevisit(target.id, overview)
                ? () => {
                    setViewing(target.id);
                    if (target.id === "brand") void loadGallery();
                  }
                : null;
            }}
          />
          {step === "checkout" ? null : (
            <p className="ob-small muted">
              You can close this page and come back any time to continue.
            </p>
          )}
          <div className="ob-foot-actions">
            <AccountMenu
              label={hostOf(overview.websiteUrl)}
              startOver={actions.startOver}
              subscribed={cusoSubscribed(overview)}
              signOut={actions.signOut}
            />
            <StartOver
              className="button button-ghost button-small"
              label="Use another website"
              startOver={actions.startOver}
              subscribed={cusoSubscribed(overview)}
            />
          </div>
        </footer>
      )}
    </div>
  );
}
