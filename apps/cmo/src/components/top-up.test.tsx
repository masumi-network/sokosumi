import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  cmoBilling,
  cmoPlans,
  cmoOverview as overview,
} from "../test-fixtures/cmo";
import { OutOfCreditsBanner } from "./app/cmo-app";
import { PausedBanner, subscribeOffer } from "./app/paused";
import { SettingsPage } from "./app/settings-page";
import { CheckoutStep } from "./onboarding/checkout-step";
import { Refusal } from "./onboarding/refusal";
import {
  type SkipSubscription,
  type StartTopUp,
  skipOffer,
  topUpOffer,
} from "./top-up";

const startTopUp: StartTopUp = async () => ({ url: null, error: null });

describe("topUpOffer", () => {
  it("offers the top-up for a Cuso with an active subscription", () => {
    expect(
      topUpOffer(
        overview({ billing: cmoBilling({ status: "active" }) }),
        startTopUp,
      ),
    ).toBe(startTopUp);
  });

  it("offers none for a Cuso without one", () => {
    expect(
      topUpOffer(
        overview({ billing: cmoBilling({ status: "past_due" }) }),
        startTopUp,
      ),
    ).toBeNull();
  });
});

describe("the out-of-credits banner", () => {
  it("offers the top-up", () => {
    const html = renderToStaticMarkup(
      <OutOfCreditsBanner topUp={startTopUp} />,
    );
    expect(html).toContain("out of credits");
    expect(html).toContain(">Top up</button>");
    expect(html).not.toContain("href=");
  });

  it("says he is paused without a top-up for an unsubscribed Cuso", () => {
    const html = renderToStaticMarkup(<OutOfCreditsBanner topUp={null} />);
    expect(html).toContain("out of credits");
    expect(html).not.toMatch(/top up/i);
  });
});

describe("a refusal", () => {
  it("offers the top-up when credits ran out", () => {
    const html = renderToStaticMarkup(
      <Refusal text="You're out of credits" topUp={startTopUp} />,
    );
    expect(html).toContain("You&#x27;re out of credits.");
    expect(html).toContain(">Top up</button>");
    expect(html).not.toContain("Sokosumi");
    expect(html).not.toContain("href=");
  });

  it("offers none for an unsubscribed Cuso", () => {
    const html = renderToStaticMarkup(
      <Refusal text="You're out of credits" topUp={null} />,
    );
    expect(html).toContain("You&#x27;re out of credits.");
    expect(html).not.toMatch(/top up/i);
  });

  it("offers the plan checkout, never a top-up, to an unsubscribed Cuso out of credits", () => {
    const html = renderToStaticMarkup(
      <Refusal
        text="You're out of credits"
        topUp={null}
        subscribe={startTopUp}
      />,
    );
    expect(html).toContain("You&#x27;re out of credits.");
    expect(html).toContain(">Subscribe</button>");
    expect(html).not.toMatch(/top up/i);
  });

  it("offers the plan checkout when Cuso is paused for want of a plan", () => {
    const html = renderToStaticMarkup(
      <Refusal
        text="Cuso is paused until a CMO plan is paid"
        topUp={null}
        subscribe={startTopUp}
      />,
    );
    expect(html).toContain("Cuso is paused until a CMO plan is paid");
    expect(html).toContain(">Subscribe</button>");
  });

  it("shows any other reason as it is", () => {
    const html = renderToStaticMarkup(
      <Refusal text="Cuso is busy" topUp={startTopUp} />,
    );
    expect(html).toContain("Cuso is busy");
    expect(html).not.toContain("Top up");
  });
});

describe("Settings", () => {
  const settings = (topUp: StartTopUp | null) =>
    renderToStaticMarkup(
      <SettingsPage
        overview={overview()}
        section="billing"
        name="Ada"
        email="ada@example.com"
        startOver={async () => null}
        setTimeZone={async () => null}
        setEmailAsks={async () => null}
        setRecoveryEmails={async () => null}
        signOut={async () => {}}
        topUp={topUp}
        plans={[]}
        changePlan={async () => ({ change: null, error: null })}
        openPortal={async () => ({ url: null, error: null })}
        subscribe={startTopUp}
      />,
    );

  it("offers the top-up beside the credits", () => {
    const html = settings(startTopUp);
    expect(html).toContain("credits available");
    expect(html).toContain(">Top up</button>");
    expect(html).not.toContain("/billing");
  });

  it("shows the credits without a top-up for an unsubscribed Cuso", () => {
    const html = settings(null);
    expect(html).toContain("credits available");
    expect(html).not.toContain("Top up");
  });
});

describe("subscribeOffer", () => {
  it("offers the plan checkout to a paused Cuso without a subscription", () => {
    expect(
      subscribeOffer(
        overview({
          subscriptionActive: false,
          billing: cmoBilling({ status: null, hasTesterCredits: true }),
        }),
        startTopUp,
      ),
    ).toBe(startTopUp);
  });

  it("offers none while he may work or when his payment needs fixing", () => {
    expect(
      subscribeOffer(overview({ subscriptionActive: true }), startTopUp),
    ).toBeNull();
    expect(
      subscribeOffer(
        overview({
          subscriptionActive: false,
          billing: cmoBilling({ status: "past_due" }),
        }),
        startTopUp,
      ),
    ).toBeNull();
  });
});

describe("continuing without a subscription (testers)", () => {
  const skip: SkipSubscription = async () => null;
  const LABEL = "Continue without a subscription (testers)";

  it("is offered only when Core allows this person", () => {
    expect(
      skipOffer(
        overview({ billing: cmoBilling({ maySkipSubscription: true }) }),
        skip,
      ),
    ).toBe(skip);
    expect(
      skipOffer(
        overview({ billing: cmoBilling({ maySkipSubscription: false }) }),
        skip,
      ),
    ).toBeNull();
  });

  it("shows under the plans on the Subscribe step only with the offer", () => {
    const step = (offer: SkipSubscription | null) =>
      renderToStaticMarkup(
        <CheckoutStep
          plans={cmoPlans}
          phase="choosing"
          onCheckout={async () => ({ url: null, error: null })}
          onShowPlans={() => {}}
          skip={offer}
        />,
      );
    expect(step(skip)).toContain(LABEL);
    expect(step(null)).not.toContain(LABEL);
  });

  it("shows beside Subscribe when Cuso is paused, only with the offer", () => {
    const banner = (offer: SkipSubscription | null) =>
      renderToStaticMarkup(
        <PausedBanner
          pause="subscribe"
          billing={cmoBilling()}
          subscribe={startTopUp}
          openPortal={async () => ({ url: null, error: null })}
          skip={offer}
        />,
      );
    expect(banner(skip)).toContain(LABEL);
    expect(banner(null)).not.toContain(LABEL);
  });

  it("shows beside Subscribe on a hiring step's refusal, never beside a top-up", () => {
    const paused = renderToStaticMarkup(
      <Refusal
        text="Cuso is paused until a CMO plan is paid"
        topUp={null}
        subscribe={startTopUp}
        skip={skip}
      />,
    );
    expect(paused).toContain(LABEL);
    const outOfCredits = renderToStaticMarkup(
      <Refusal
        text="You're out of credits"
        topUp={null}
        subscribe={startTopUp}
        skip={skip}
      />,
    );
    expect(outOfCredits).toContain(LABEL);
    const subscribed = renderToStaticMarkup(
      <Refusal text="You're out of credits" topUp={startTopUp} skip={skip} />,
    );
    expect(subscribed).not.toContain(LABEL);
  });
});
