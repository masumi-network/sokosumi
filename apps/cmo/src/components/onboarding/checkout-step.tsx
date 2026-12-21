"use client";

import type { CmoOverview, CmoSubscriptionPlan } from "@sokosumi/core-client";
import {
  cmoMonthAtLevel,
  cmoMonthFloor,
  cmoVolumeLevelForTier,
} from "@sokosumi/utils";
import { ArrowRight, Check, Gift, Loader2 } from "lucide-react";
import { useState, useTransition } from "react";
import { usePlansViewed } from "../../hooks/effects/use-analytics";
import { useTimeout } from "../../hooks/effects/use-timeout";
import { beginCheckout, planItem, track } from "../../lib/analytics";
import { channelLabel } from "../../lib/calendar";
import { channelInfo, channelKey } from "../../lib/channels";
import { postsGoingOut } from "../../lib/strategy";
import { AdCreditsTotal } from "../ad-credits-total";
import { ChannelIcon } from "../channel-icon";
import { CusoVideo } from "../cuso-video";
import { ShortLegalNotice } from "../legal-notice";
import { money } from "../strategy-core";
import { type SkipSubscription, SkipSubscriptionButton } from "../top-up";
import { CheckoutAdBudget } from "./checkout-ad-budget";
import { CusoScene, ONBOARDING_CUSO_SIZE } from "./cuso-scene";
import type { CheckoutPhase } from "./step";

type Interval = CmoSubscriptionPlan["interval"];
type Strategy = NonNullable<CmoOverview["strategy"]>;

/** The networks CMO posts on, for a page without a strategy. */
const NETWORKS = [
  "x",
  "youtube",
  "instagram",
  "tiktok",
  "linkedin",
  "facebook",
];

/** What a plan posts on all six networks, as the landing page says it, when there is no strategy yet. */
function planLine(tier: string): string {
  const { total } = cmoMonthFloor(
    NETWORKS.map((channel) => ({ channel })),
    cmoVolumeLevelForTier(tier),
  );
  return `About ${Math.round(total / 10) * 10} posts a month on six networks`;
}

/**
 * How a plan is framed beside its name: Growth as the start, Scale as the
 * plan with everything. Judgements, not counts: nothing says how many pick
 * a plan.
 */
const PLAN_FRAMES: Record<string, string> = {
  growth: "Strong start",
  scale: "Everything included",
};

/**
 * Tier summaries and feature lists, word for word from www.cmo.xyz/pricing
 * (apps/cmo-website/public/pricing/index.html): change both together.
 */
const PLAN_DESCRIPTIONS: Record<string, string> = {
  starter: "Full CMO stack included, sized for steady weekly volume.",
  growth:
    "Higher posting cadence with 2.5x monthly AI credits and more videos.",
  scale:
    "Maximum monthly output for teams pushing video, social, and search daily.",
};

const PLAN_FEATURES: Record<string, readonly string[]> = {
  starter: [
    "1 commercial video / week",
    "10 short videos / week",
    "All 6 social networks, Google & Meta Ads, weekly SEO/GEO/AEO audits",
    "Brand Brain, Competitor & Trend Radar, weekly reviews, comment replies",
    "Edit, pause, or undo any post, any time + MCP agent access",
  ],
  growth: [
    "Everything in Starter",
    "2.5x monthly AI credits (25,000 / mo)",
    "2 commercial videos / week",
    "16 short videos / week",
    "More credit headroom for daily reactions, videos & on-demand creative studio",
  ],
  scale: [
    "Everything in Growth",
    "5x monthly AI credits (50,000 / mo)",
    "3 commercial videos / week",
    "28 short videos / week",
    "Direct onboarding call with the founding team",
  ],
};

/** The pricing page's bonus on every plan: Alexa reviews each post. */
function AlexaBonus() {
  return (
    <span className="ob-plan-bonus">
      <img src="/images/alexa.jpg" alt="" width={36} height={36} />
      <span>
        <span className="ob-plan-bonus-name">
          <strong>Alexa-In-The-Loop</strong>
          <span className="ob-plan-bonus-tag">Bonus</span>
        </span>
        <span className="ob-plan-bonus-text">
          Our CMO reviews every post before it goes live. Free for now.
        </span>
      </span>
    </span>
  );
}

/** A plan's monthly credits, in plain words. */
function creditsLine(credits: number): string {
  return `${credits.toLocaleString("en")} AI credits a month`;
}

/**
 * How many posts a plan makes of this strategy a month, as they go out (a
 * short video is a post on each network): the month is written at the top
 * volume, and each plan makes its share of it (Core makes the same).
 */
function planPosts(strategy: Strategy, tier: string): number {
  // cmo-v22: Core writes the month after payment, so each plan promises
  // its floor, from the strategy's networks alone.
  if (strategy.monthWriter)
    return cmoMonthFloor(strategy.channels, cmoVolumeLevelForTier(tier)).total;
  const { made } = cmoMonthAtLevel(
    strategy.calendar,
    cmoVolumeLevelForTier(tier),
  );
  return postsGoingOut(strategy.calendar, made);
}

/** What a plan makes of the month, in one plain line. */
function postsLine(posts: number, most: number, floor: boolean): string {
  if (floor) return `At least ${posts} posts a month`;
  if (posts >= most) return `All ${posts} posts a month`;
  const about = posts >= 20 ? Math.round(posts / 10) * 10 : posts;
  return `About ${about} posts a month`;
}

/** A plan's price in its currency's main unit. */
function price(plan: CmoSubscriptionPlan, months = 1): string {
  return money(plan.priceAmount / 100 / months, plan.currency.toUpperCase());
}

/** The tier's slug is Polar's; only its first letter is ours. */
function tierName(tier: string): string {
  return tier.charAt(0).toUpperCase() + tier.slice(1);
}

/**
 * The switch's word for the yearly saving: whole free months when every plan's
 * year costs a whole number of its months less than twelve, else a percent.
 * When the person has a VIP/referral free-month offer, yearly gives 2 + 1 free.
 */
function yearlyLabel(
  plans: CmoSubscriptionPlan[],
  vipFreeMonth = false,
): string | null {
  const free = plans
    .filter((plan) => plan.interval === "year")
    .flatMap((year) => {
      const month = monthlyOf(plans, year.tier);
      return month ? [12 - year.priceAmount / month.priceAmount] : [];
    });
  const months = free[0];
  if (
    months !== undefined &&
    Number.isInteger(months) &&
    months >= 1 &&
    free.every((each) => each === months)
  ) {
    if (vipFreeMonth) return `${months} + 1 months free`;
    return months === 1 ? "1 month free" : `${months} months free`;
  }
  const saving = yearlySaving(plans);
  if (vipFreeMonth)
    return saving > 0 ? `Save ${saving}% + 1 month free` : "1 month free";
  return saving > 0 ? `Save ${saving}%` : null;
}

function monthlyOf(
  plans: CmoSubscriptionPlan[],
  tier: string,
): CmoSubscriptionPlan | undefined {
  return plans.find((plan) => plan.interval === "month" && plan.tier === tier);
}

/** A tier's year paid at once against twelve months of it, in minor units. */
function savedInAYear(plans: CmoSubscriptionPlan[], tier: string): number {
  const month = monthlyOf(plans, tier);
  const year = plans.find(
    (plan) => plan.interval === "year" && plan.tier === tier,
  );
  return month && year
    ? Math.max(0, month.priceAmount * 12 - year.priceAmount)
    : 0;
}

/** What paying a year at once saves against twelve months, in whole percent. */
function yearlySaving(plans: CmoSubscriptionPlan[]): number {
  const savings = plans
    .filter((plan) => plan.interval === "year")
    .map((year) => {
      const month = plans.find(
        (plan) => plan.interval === "month" && plan.tier === year.tier,
      );
      return month ? 1 - year.priceAmount / (month.priceAmount * 12) : 0;
    });
  return Math.max(0, Math.round(Math.max(0, ...savings) * 100));
}

/** The networks the approved month posts on; ads are not a network here. */
function strategyNetworks(strategy: Strategy | null): string[] {
  // cmo-v22: the calendar holds a few examples; the plan's networks are its own.
  if (strategy?.monthWriter)
    return NETWORKS.filter((network) =>
      strategy.channels.some((entry) => channelKey(entry.channel) === network),
    );
  const live = strategy?.calendar.filter((entry) => entry.status !== "skipped");
  if (!live?.length) return NETWORKS;
  return [
    ...new Set(
      live
        .filter((entry) => channelInfo(entry.channel)?.group !== "ads")
        .flatMap((entry) => [entry.channel, ...(entry.alsoOn ?? [])])
        .map((channel) => channelKey(channel) ?? channel),
    ),
  ];
}

interface CheckoutStepProps {
  allowAdBudget?: boolean;
  adLimit?: number | undefined;
  /** The CMO plans as Core lists them; empty when they could not be read. */
  plans: CmoSubscriptionPlan[];
  phase: CheckoutPhase;
  /** The approved plan, to say what a subscription buys. */
  strategy?: Strategy | null;
  /** Starts Polar's checkout; the browser goes to the returned URL. */
  onCheckout: (
    interval: Interval,
    tier: string,
    adBudgetCents?: number,
  ) => Promise<{ url: string | null; error: string | null }>;
  onCheckPayment?: () => Promise<boolean>;
  /** Back from the confirming state to the plans. */
  onShowPlans: () => void;
  /** Continues without a subscription, for a tester Core allows it. */
  skip?: SkipSubscription | null;
  /** Person claimed a VIP invite: monthly plans apply 100% off month 1 automatically. */
  vipFreeMonth?: boolean;
}

/**
 * Hiring's step after the approved plan (ADR 0068): the month's networks,
 * the CMO plans opening on Monthly + Growth, then Polar's hosted checkout.
 * Back from Polar it waits for the payment's confirmation; the accounts and
 * Launch come next.
 */
export function CheckoutStep({
  plans,
  phase,
  strategy = null,
  onCheckout,
  onShowPlans,
  onCheckPayment,
  skip = null,
  vipFreeMonth: eligibleForVip = false,
  allowAdBudget = false,
  adLimit,
}: CheckoutStepProps) {
  // Monthly first so founders are not met with an annual lump sum; yearly is one tap away.
  const [interval, setInterval] = useState<Interval>(() =>
    plans.some((plan) => plan.interval === "month") ? "month" : "year",
  );
  const [adBudget, setAdBudget] = useState(0);
  const vipFreeMonth = eligibleForVip && !adBudget;
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, startOpening] = useTransition();
  const [delayed, setDelayed] = useState(false);
  const [checking, startChecking] = useTransition();
  const [checked, setChecked] = useState<boolean | null>(null);
  useTimeout(() => setDelayed(true), phase === "confirming" ? 30_000 : null);
  usePlansViewed(phase === "choosing", plans, interval);

  if (phase === "confirming") {
    return (
      <section className="ob-checkout ob-checkout-confirming">
        <div className="ob-lead">
          <CusoScene
            scene="subscribe"
            now={delayed ? null : "Confirming your payment"}
          />
          <h1 className="ob-h1">
            {delayed ? "Still waiting for confirmation." : "Almost there."}
          </h1>
          <p className="ob-confirming muted" role="status">
            {delayed ? (
              checked === false ? (
                "I couldn't check your payment. I'll keep trying."
              ) : checked ? (
                "Your payment is still pending. I'll keep checking."
              ) : (
                "This is taking longer than usual. I'll keep checking."
              )
            ) : (
              <>
                <Loader2 size={16} className="spin" aria-hidden="true" />
                Confirming your payment. Then you connect your accounts and I
                start.
              </>
            )}
          </p>
        </div>
        {delayed && onCheckPayment ? (
          <>
            <p className="ob-small">
              If you paid, don't pay again. Have your receipt ready when you
              contact billing support.
            </p>
            <button
              type="button"
              className="button"
              disabled={checking}
              onClick={() =>
                startChecking(async () => setChecked(await onCheckPayment()))
              }
            >
              {checking ? "Checking…" : "Check payment"}
            </button>
          </>
        ) : null}
        <button
          type="button"
          className="button button-ghost button-small"
          disabled={checking}
          onClick={onShowPlans}
        >
          I haven't paid, show the plans
        </button>
      </section>
    );
  }

  const offered = plans
    .filter((plan) => plan.interval === interval)
    .sort((a, b) => a.priceAmount - b.priceAmount);
  const planned = strategy && strategy.calendar.length > 0 ? strategy : null;
  const makes = new Map(
    planned
      ? offered.map((plan) => [plan.tier, planPosts(planned, plan.tier)])
      : [],
  );
  const most = Math.max(0, ...makes.values());
  // The smallest plan that makes the whole strategy. A cmo-v22 strategy has
  // no whole month yet, only floors, so the "Makes all of it" mark stays hidden.
  const floors = Boolean(planned?.monthWriter);
  const whole = planned
    ? offered.find((plan) => makes.get(plan.tier) === most)?.tier
    : undefined;
  // Default to Growth (the recommended start) until the person picks another
  // plan; a pick carries over to the other interval, which sells the same tiers.
  const defaultTier =
    offered.find((plan) => plan.tier === "growth")?.tier ?? offered[0]?.tier;
  const tier =
    offered.find((plan) => plan.tier === picked)?.tier ?? defaultTier;
  const chosen = offered.find((plan) => plan.tier === tier);
  const maximum =
    allowAdBudget && interval === "month" ? (chosen?.maxAdBudgetCents ?? 0) : 0;
  const invalid =
    maximum > 0 &&
    (!Number.isInteger(adBudget / 100) || adBudget < 0 || adBudget > maximum);
  const selected = maximum && !invalid ? adBudget : 0;
  const total = (chosen?.priceAmount ?? 0) + selected;
  const yearly = yearlyLabel(plans, vipFreeMonth);
  const networks = strategyNetworks(strategy);
  const months = interval === "year" ? 12 : 1;
  // Every card keeps the frame's row when any has one, so the rows line up.
  const framed =
    offered.length > 1 && offered.some((plan) => PLAN_FRAMES[plan.tier]);

  function checkout(chosenTier: string) {
    setError(null);
    startOpening(async () => {
      try {
        const result = selected
          ? await onCheckout(interval, chosenTier, selected)
          : await onCheckout(interval, chosenTier);
        if (result.url) {
          const plan = offered.find(
            (candidate) => candidate.tier === chosenTier,
          );
          if (plan) track(...beginCheckout(plan));
          window.location.assign(result.url);
          return;
        }
        setError(result.error ?? "Could not open the checkout. Try again.");
      } catch {
        setError("Could not open the checkout. Try again.");
      }
    });
  }

  return (
    <section className="ob-checkout">
      <div className="ob-lead">
        <CusoVideo
          clip="correct"
          fallback="correct"
          size={ONBOARDING_CUSO_SIZE}
          className="ob-subscribe-cuso"
        />
        <h1 className="ob-h1">Your strategy is ready.</h1>
        <p className="muted">
          You can make manual drafts on any network or review posts before they
          go live. Nothing posts until you connect an account.
        </p>
        <ul
          className="ob-networks-row"
          aria-label={`Posts on ${networks.map(channelLabel).join(", ")}`}
        >
          {networks.map((network) => (
            <li key={network} title={channelLabel(network)}>
              <ChannelIcon channel={network} size={22} />
            </li>
          ))}
        </ul>
      </div>

      {plans.length === 0 ? (
        <p className="alert" role="alert">
          Plans aren't available right now. Reload the page to try again.
        </p>
      ) : (
        <>
          {vipFreeMonth ? (
            <p className="ob-vip-banner">
              <span className="ob-vip-badge">
                {interval === "year" ? "2 + 1 months free" : "1 month free"}
              </span>
              <span className="ob-vip-note">
                {interval === "year"
                  ? "First month $0, then 2 months free on yearly · Auto-renews, cancel any time."
                  : "First month $0 · Auto-renews monthly, cancel any time."}
              </span>
            </p>
          ) : null}

          <div className="ob-tabs ob-billing" role="group" aria-label="Billing">
            <button
              type="button"
              disabled={
                opening || !plans.some((plan) => plan.interval === "month")
              }
              aria-pressed={interval === "month"}
              onClick={() => {
                setInterval("month");
                track("billing_period_select", { billing_period: "month" });
              }}
            >
              Monthly
            </button>
            <button
              type="button"
              disabled={
                opening || !plans.some((plan) => plan.interval === "year")
              }
              aria-pressed={interval === "year"}
              onClick={() => {
                setAdBudget(0);
                setInterval("year");
                track("billing_period_select", { billing_period: "year" });
              }}
            >
              Yearly
            </button>
            {yearly && !(vipFreeMonth && interval === "year") ? (
              <span className="ob-yearly-note">
                <Gift size={14} aria-hidden="true" />
                <span className="ob-save">{yearly}</span> with yearly billing
              </span>
            ) : null}
          </div>

          <div className="ob-plan-options" role="group" aria-label="Plan">
            {offered.map((plan, place) => {
              const monthly = plans.find(
                (other) =>
                  other.interval === "month" && other.tier === plan.tier,
              );
              const posts = makes.get(plan.tier);
              const saved = savedInAYear(plans, plan.tier);
              const top = offered.length > 1 && place === offered.length - 1;
              const frame = framed ? PLAN_FRAMES[plan.tier] : undefined;
              const desc = PLAN_DESCRIPTIONS[plan.tier];
              const features = PLAN_FEATURES[plan.tier];
              const freeFirst = vipFreeMonth;
              const strikeMonthly = monthly ?? plan;
              return (
                <button
                  key={plan.tier}
                  type="button"
                  disabled={opening}
                  aria-pressed={plan.tier === tier}
                  className="card ob-plan-option"
                  onClick={(event) => {
                    const option = event.currentTarget;
                    if (!plan.maxAdBudgetCents) setAdBudget(0);
                    setPicked(plan.tier);
                    if (window.matchMedia("(max-width: 768px)").matches) {
                      requestAnimationFrame(() =>
                        option.scrollIntoView?.({ block: "nearest" }),
                      );
                    }
                    track("select_item", {
                      item_list_id: `plans_${interval}`,
                      items: [planItem(plan)],
                    });
                  }}
                >
                  {plan.tier === whole && offered.length > 1 && !floors ? (
                    <span className="ob-plan-fit">Makes all of it</span>
                  ) : null}
                  <span className="ob-plan-head">
                    <span className="ob-plan-name">{tierName(plan.tier)}</span>
                    {framed ? (
                      frame ? (
                        <span
                          className={
                            top
                              ? "ob-plan-frame ob-plan-frame-top"
                              : "ob-plan-frame"
                          }
                        >
                          {frame}
                        </span>
                      ) : (
                        <span
                          className="ob-plan-frame-room"
                          aria-hidden="true"
                        />
                      )
                    ) : null}
                  </span>
                  {desc ? (
                    <span className="ob-plan-desc muted">{desc}</span>
                  ) : null}
                  <span className="ob-plan-price">
                    {/* Both intervals fill the same lines, so switching never moves the cards. */}
                    {freeFirst ? (
                      <s className="ob-plan-strike ob-swap">
                        {price(strikeMonthly)} a month
                      </s>
                    ) : interval === "year" && monthly ? (
                      <s className="ob-small muted ob-swap">
                        {price(monthly)} a month
                      </s>
                    ) : (
                      <span className="ob-small" aria-hidden="true">
                        {"\u00a0"}
                      </span>
                    )}
                    {freeFirst ? (
                      <span
                        key={`${interval}-vip`}
                        className="ob-value ob-value-cut ob-swap"
                      >
                        <span className="ob-price-zero">
                          {money(0, plan.currency.toUpperCase())}
                        </span>{" "}
                        <span className="ob-small ob-price-period">
                          first month
                        </span>
                      </span>
                    ) : (
                      <span key={interval} className="ob-value ob-swap">
                        {price(plan, months)}{" "}
                        <span className="ob-small muted">a month</span>
                      </span>
                    )}
                    <span className="ob-plan-billing">
                      <span
                        key={`${interval}-billed`}
                        className={
                          freeFirst
                            ? "ob-small ob-plan-saving ob-swap"
                            : "ob-small muted ob-swap"
                        }
                      >
                        {freeFirst
                          ? interval === "year"
                            ? `Then ${price(plan)}/yr (${price(plan, 12)}/mo)`
                            : `Then ${price(plan)}/mo, auto-renews`
                          : interval === "year"
                            ? `${price(plan)} billed yearly`
                            : "Billed monthly"}
                      </span>
                      {freeFirst ? (
                        <span
                          key={`${interval}-saved`}
                          className="ob-small muted ob-swap"
                        >
                          {interval === "year"
                            ? "2 + 1 months free · Auto-renews, cancel any time"
                            : "Cancel any time before renewal"}
                        </span>
                      ) : saved > 0 ? (
                        <span
                          key={`${interval}-saved`}
                          className={
                            interval === "year"
                              ? "ob-small ob-plan-saving ob-swap"
                              : "ob-small muted ob-swap"
                          }
                        >
                          {interval === "year"
                            ? `You save ${money(saved / 100, plan.currency.toUpperCase())} a year`
                            : `Yearly saves ${money(saved / 100, plan.currency.toUpperCase())}`}
                        </span>
                      ) : null}
                    </span>
                  </span>
                  <span className="ob-plan-includes">
                    <span className="ob-plan-posts">
                      {posts !== undefined
                        ? postsLine(posts, most, floors)
                        : planLine(plan.tier)}
                    </span>
                    <span className="ob-small muted">
                      {creditsLine(plan.credits)}
                    </span>
                    {features ? (
                      <span className="ob-plan-features" role="list">
                        {features.map((item) => (
                          <span
                            key={item}
                            className="ob-plan-feature"
                            role="listitem"
                          >
                            <Check size={13} aria-hidden="true" />
                            <span>{item}</span>
                          </span>
                        ))}
                      </span>
                    ) : null}
                  </span>
                  <AlexaBonus />
                </button>
              );
            })}
          </div>

          {chosen && maximum > 0 ? (
            <div className="ob-order">
              <CheckoutAdBudget
                adBudget={adBudget}
                selected={selected}
                maximum={maximum}
                invalid={invalid}
                adLimit={adLimit}
                freeMonthOffer={eligibleForVip}
                disabled={opening}
                onChange={setAdBudget}
              />
              {selected > 0 ? (
                <div className="ob-order-summary">
                  <h3>Order summary</h3>
                  <AdCreditsTotal
                    planLabel={`${tierName(chosen.tier)} plan`}
                    plan={price(chosen)}
                    credits={money(selected / 100, "USD")}
                    total={money(total / 100, "USD")}
                    initial
                  />
                </div>
              ) : null}
            </div>
          ) : chosen &&
            allowAdBudget &&
            interval === "year" &&
            monthlyOf(plans, chosen.tier)?.maxAdBudgetCents ? (
            <p className="note">
              A marketing budget is available with monthly billing only.
            </p>
          ) : null}
          {/* On a phone this bar stays on screen while the plans scroll. */}
          <div className="ob-start">
            {chosen && !invalid ? (
              <p className="ob-selection ob-small" role="status">
                <span>
                  Selected <b>{tierName(chosen.tier)}</b>
                </span>
                <span>
                  {vipFreeMonth ? "Renews at " : ""}
                  {selected ? money(total / 100, "USD") : price(chosen)}{" "}
                  {selected
                    ? "today"
                    : interval === "year"
                      ? "a year"
                      : "a month"}
                </span>
              </p>
            ) : null}
            {/* Beside the button that was pressed; on a phone it stays in the bar. */}
            {error ? (
              <p className="alert" role="alert">
                {error}
              </p>
            ) : null}
            <button
              type="button"
              className="button ob-wide"
              disabled={opening || !tier || invalid}
              onClick={() => tier && checkout(tier)}
            >
              {opening
                ? "Opening checkout…"
                : invalid
                  ? "Check the marketing budget above"
                  : chosen
                    ? vipFreeMonth
                      ? `Start ${tierName(chosen.tier)} for ${money(0, chosen.currency.toUpperCase())} today`
                      : `Start ${tierName(chosen.tier)} for ${selected ? money(total / 100, "USD") : price(chosen)} ${selected ? "today" : chosen.interval === "year" ? "a year" : "a month"}`
                    : "Continue to payment"}
              {opening || invalid ? null : (
                <ArrowRight size={16} aria-hidden="true" />
              )}
            </button>
          </div>
          <div className="ob-checkout-trust">
            <ul className="ob-assure">
              {vipFreeMonth ? (
                <>
                  <li>
                    <Check size={14} aria-hidden="true" />
                    {chosen
                      ? chosen.interval === "year"
                        ? `${money(0, chosen.currency.toUpperCase())} today, then ${price(chosen)}/yr (2 + 1 months free, auto-renews).`
                        : `${money(0, chosen.currency.toUpperCase())} today, then ${price(chosen)}/mo (auto-renews).`
                      : "$0 today, then regular plan rate (auto-renews)."}
                  </li>
                  <li>
                    <Check size={14} aria-hidden="true" />
                    Cancel any time before renewal.
                  </li>
                </>
              ) : (
                <li>
                  <Check size={14} aria-hidden="true" />
                  Cancel any time.
                </li>
              )}
            </ul>
            <ShortLegalNotice />
            {skip ? <SkipSubscriptionButton skip={skip} /> : null}
          </div>
        </>
      )}
    </section>
  );
}
