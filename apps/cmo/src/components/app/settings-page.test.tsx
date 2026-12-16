import type { CmoOverview } from "@sokosumi/core-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AGENT_NAME } from "../../lib/agent";
import {
  cmoOverview,
  cmoPlans,
  cmoStrategyVersion,
} from "../../test-fixtures/cmo";
import { ChannelsPage } from "./channels-page";
import type { Section } from "./settings-layout";
import { SettingsPage } from "./settings-page";

const SUBSCRIBED = {
  tier: "growth",
  interval: "month",
  status: "active",
  periodEnd: new Date("2027-01-13T10:00:00.000Z"),
  cancelAtPeriodEnd: false,
} as const;

/** The Settings page's text for a Cuso with this billing block. */
function settings(
  billing: Partial<CmoOverview["billing"]> = {},
  mayHire = false,
) {
  const overview = cmoOverview();
  return markup(billing, mayHire, overview).replace(/<[^>]+>/g, " ");
}

function markup(
  billing: Partial<CmoOverview["billing"]>,
  mayHire: boolean,
  overview = cmoOverview(),
  section: Section = "billing",
) {
  return renderToStaticMarkup(
    <SettingsPage
      overview={{
        ...overview,
        billing: { ...overview.billing, availableCredits: 8400.7, ...billing },
      }}
      section={section}
      name="Ada"
      email="ada@acme.io"
      startOver={async () => null}
      setTimeZone={async () => null}
      setEmailAsks={async () => null}
      setRecoveryEmails={async () => null}
      signOut={async () => {}}
      topUp={null}
      plans={cmoPlans}
      changePlan={async () => ({ change: null, error: null })}
      openPortal={async () => ({ url: null, error: null })}
      subscribe={async () => ({ url: null, error: null })}
      mayHire={mayHire}
    />,
  );
}

describe("Settings: another website and starting over", () => {
  it("offers a second Cuso as a link to the hire form, apart from Start over", () => {
    const html = markup({}, true, cmoOverview(), "account");
    const hire = html.indexOf('href="/?hire=1"');
    const stop = html.indexOf(`Stop this ${AGENT_NAME}`);
    expect(hire).toBeGreaterThan(-1);
    expect(html).toContain(`Hire ${AGENT_NAME} for another website`);
    expect(html).toContain("This one keeps working.");
    // Start over archives this Cuso: its own section, after the hire offer.
    expect(stop).toBeGreaterThan(hire);
    const another = html.slice(html.indexOf("Another website"), stop);
    expect(another).not.toContain("Start over");
    expect(html.slice(stop)).toContain("Start over");
    expect(html.slice(stop)).toContain("his unsent posts are canceled");
  });

  it("leaves the hire offer out for a person who may not hire", () => {
    const text = markup({}, false, cmoOverview(), "account");
    expect(text).not.toContain("Another website");
    expect(text).not.toContain("/?hire=1");
    expect(text).toContain("Start over");
  });

  it("shows Restart from scratch (Admin) only when overview.canAdminRestart is true", () => {
    const nonAdminHtml = renderToStaticMarkup(
      <SettingsPage
        overview={cmoOverview({ canAdminRestart: false })}
        section="account"
        name="Ada"
        email="ada@acme.io"
        startOver={async () => null}
        adminRestart={async () => null}
        setTimeZone={async () => null}
        setEmailAsks={async () => null}
        setRecoveryEmails={async () => null}
        signOut={async () => {}}
        topUp={null}
        plans={cmoPlans}
        changePlan={async () => ({ change: null, error: null })}
        openPortal={async () => ({ url: null, error: null })}
        subscribe={async () => ({ url: null, error: null })}
      />,
    );
    expect(nonAdminHtml).not.toContain("Restart from scratch (Admin)");

    const adminHtml = renderToStaticMarkup(
      <SettingsPage
        overview={cmoOverview({ canAdminRestart: true })}
        section="account"
        name="Ada"
        email="ada@acme.io"
        startOver={async () => null}
        adminRestart={async () => null}
        setTimeZone={async () => null}
        setEmailAsks={async () => null}
        setRecoveryEmails={async () => null}
        signOut={async () => {}}
        topUp={null}
        plans={cmoPlans}
        changePlan={async () => ({ change: null, error: null })}
        openPortal={async () => ({ url: null, error: null })}
        subscribe={async () => ({ url: null, error: null })}
      />,
    );
    expect(adminHtml).toContain("Restart from scratch (Admin)");
    expect(adminHtml).toContain(
      "Keeps the subscription, credits, connected accounts, and published posts.",
    );
  });
});

describe("Settings: the time zone", () => {
  it("says which time zone Cuso's routines run in, and offers to change it", () => {
    const overview = cmoOverview();
    const text = renderToStaticMarkup(
      <SettingsPage
        overview={{ ...overview, timeZone: "America/Los_Angeles" }}
        section="cuso"
        name="Ada"
        email="ada@acme.io"
        startOver={async () => null}
        setTimeZone={async () => null}
        setEmailAsks={async () => null}
        setRecoveryEmails={async () => null}
        signOut={async () => {}}
        topUp={null}
        plans={cmoPlans}
        changePlan={async () => ({ change: null, error: null })}
        openPortal={async () => ({ url: null, error: null })}
        subscribe={async () => ({ url: null, error: null })}
      />,
    ).replace(/<[^>]+>/g, " ");
    expect(text).toContain(`${AGENT_NAME} works on America/Los Angeles time.`);
    expect(text).toContain("Change");
  });
});

describe("Settings: asks by email", () => {
  function emailCard(emailAsks: CmoOverview["emailAsks"]) {
    return renderToStaticMarkup(
      <SettingsPage
        overview={{ ...cmoOverview(), emailAsks }}
        section="notifications"
        name="Ada"
        email="ada@acme.io"
        startOver={async () => null}
        setTimeZone={async () => null}
        setEmailAsks={async () => null}
        setRecoveryEmails={async () => null}
        signOut={async () => {}}
        topUp={null}
        plans={cmoPlans}
        changePlan={async () => ({ change: null, error: null })}
        openPortal={async () => ({ url: null, error: null })}
        subscribe={async () => ({ url: null, error: null })}
      />,
    );
  }

  it("offers On and Off, off by default, while Cuso can send email", () => {
    const html = emailCard({
      available: true,
      enabled: false,
      recoveryEmails: true,
    });
    expect(html).toContain(`Email me when ${AGENT_NAME} needs me`);
    expect(html).toMatch(/aria-pressed="true"[^>]*>Off</);
  });

  it("offers the reminders about unfinished steps beside the asks, on as the person left them", () => {
    const on = emailCard({
      available: true,
      enabled: false,
      recoveryEmails: true,
    });
    expect(on).toContain("Reminders about unfinished steps");
    expect(on).toMatch(
      /Reminders about unfinished steps[\s\S]*aria-pressed="true"[^>]*>On</,
    );
    const off = emailCard({
      available: true,
      enabled: false,
      recoveryEmails: false,
    });
    expect(off).toMatch(
      /Reminders about unfinished steps[\s\S]*aria-pressed="false"[^>]*>On</,
    );
  });

  it("leaves the card out while the email channel is off", () => {
    const html = emailCard({
      available: false,
      enabled: true,
      recoveryEmails: true,
    });
    expect(html).not.toContain("Email me when");
  });
});

describe("Settings: the CMO subscription", () => {
  it("shows the tier, what it gives and costs, the renewal date and the credits left", () => {
    const text = settings(SUBSCRIBED);

    expect(text).toContain("Growth");
    expect(text).toContain("25,000 credits a month, $500 a month");
    expect(text).toContain("Renews on 13 January 2027.");
    expect(text).toContain("8,400");
    expect(text).toContain("credits available");
    expect(text).not.toContain("payment failed");
  });

  it("says yearly for a yearly plan", () => {
    expect(settings({ ...SUBSCRIBED, interval: "year" })).toContain(
      "25,000 credits a month, $5,000 a year",
    );
  });

  it("shows the end date instead of a renewal once a cancel is scheduled", () => {
    const text = settings({ ...SUBSCRIBED, cancelAtPeriodEnd: true });

    expect(text).toContain(
      `Ends on 13 January 2027. ${AGENT_NAME} works until then.`,
    );
    expect(text).not.toContain("Renews on");
  });

  it("names the failed payment when the subscription is past due", () => {
    const text = settings({ ...SUBSCRIBED, status: "past_due" });

    expect(text).toContain("The last payment failed.");
    expect(text).toContain("Growth");
    expect(text).not.toContain("Renews on");
  });

  it("offers the plan checkout without a subscription", () => {
    const text = settings();

    expect(text).toContain("8,400");
    expect(text).toContain("No CMO plan yet");
    expect(text).toContain("Subscribe");
    expect(text).not.toContain("Renews on");
    expect(text).not.toContain("payment failed");
    expect(text).not.toContain("Tester credits");
  });

  it("lets a Cuso with Tester credits subscribe and keep them", () => {
    const text = settings({ hasTesterCredits: true });

    expect(text).toContain("Subscribe");
    expect(text).toContain("You keep the credits you have");
  });
});

describe("Settings: changing the plan and the billing portal", () => {
  const owner = { ...SUBSCRIBED, viewerCanManage: true };

  it("offers an owner or admin the other plans of the interval, by credits", () => {
    const text = settings(owner);

    expect(text).toContain("Move to Starter");
    expect(text).toContain("Move to Scale");
    expect(text).not.toContain("Move to Growth");
    expect(text.indexOf("Move to Starter")).toBeLessThan(
      text.indexOf("Move to Scale"),
    );
    expect(text).toContain("50,000 credits a month");
    expect(text).toContain("Manage billing");
  });

  it("offers the yearly plans on a yearly subscription", () => {
    const text = settings({ ...owner, interval: "year" });

    expect(text).toContain("Move to Scale");
    expect(text).toContain("$10,000 a year");
    expect(text).not.toContain("$1,000 a month");
  });

  it("shows a pending downgrade and the way to keep the plan", () => {
    const text = settings({ ...owner, pendingTier: "starter" });

    expect(text).toContain("Moves to Starter on 13 January 2027.");
    expect(text).toContain("Keep my plan");
  });

  it("offers no Keep my plan without a pending downgrade", () => {
    expect(settings(owner)).not.toContain("Keep my plan");
  });

  it("keeps the portal but no plan change while past due or cancelled", () => {
    for (const billing of [
      { ...owner, status: "past_due" },
      { ...owner, cancelAtPeriodEnd: true },
    ]) {
      const text = settings(billing);

      expect(text).not.toContain("Move to");
      expect(text).toContain("Manage billing");
    }
  });

  it("shows other members neither the plan change, the pending downgrade nor the portal", () => {
    const text = settings({
      ...SUBSCRIBED,
      pendingTier: "starter",
      viewerCanManage: false,
    });

    expect(text).toContain("Growth");
    expect(text).not.toContain("Move to");
    expect(text).not.toContain("Moves to Starter");
    expect(text).not.toContain("Keep my plan");
    expect(text).not.toContain("Manage billing");
  });
});

describe("Settings: what Cuso does when", () => {
  const nudge = {
    key: "cmo-strategy-nudge",
    name: "Strategy reminder",
    when: "Once, two days after a strategy waits for approval",
    description:
      "One friendly reminder when the proposed strategy has waited about two days.",
    nextRunAt: null,
    timezone: "Europe/Berlin",
  };

  it("lists the strategy reminder only while a strategy waits", () => {
    const base = cmoOverview();
    const waiting = {
      ...base,
      ...cmoStrategyVersion(null),
      routines: [nudge],
    };
    expect(markup({}, false, waiting, "cuso")).toContain("Strategy reminder");
    const approved = {
      ...base,
      ...cmoStrategyVersion(new Date("2026-11-02T09:00:00Z")),
    };
    expect(
      markup({}, false, { ...approved, routines: [nudge] }, "cuso"),
    ).not.toContain("Strategy reminder");
  });
});

describe("Settings: connect your agent (MCP)", () => {
  it("renders the Connect your agent MCP card with the endpoint and brand-aware prompt", () => {
    const html = markup({}, false, cmoOverview(), "integrations");
    expect(html).toContain("Connect your agent");
    expect(html).toContain("https://mcp.cmo.xyz");
    expect(html).toContain("https://www.cmo.xyz/connect");
    expect(html).toContain("Check my Cuso status for Acme");
  });
});

it("shows per-network review, the legacy default and TikTok's required confirmation", () => {
  const html = renderToStaticMarkup(
    <ChannelsPage
      overview={cmoOverview({
        channelReviews: { linkedin: "always" },
        tiktokEnabled: true,
        channels: [
          {
            id: "conn-tiktok",
            provider: "tiktok",
            handle: "acme",
            displayName: "Acme",
            status: "ACTIVE",
            personalProfile: false,
          },
        ],
      })}
      compose={() => {}}
      connect={async () => ({ url: null, error: null })}
      connectAds={async () => ({ url: null, error: null })}
      onChange={() => {}}
      openSeo={() => {}}
      openNewsletter={() => {}}
      connectMeasurement={async () => ({ url: null, error: null })}
    />,
  );
  expect(html).toContain("Posting permissions");
  expect(html).not.toContain("Full autopilot");
  expect(html).toMatch(
    /Posting on LinkedIn"[^>]*><option value="review" selected/,
  );
  expect(html).toMatch(
    /Posting on X"[^<]*(?:(?!<\/select>).)*value="auto" selected/,
  );
  expect(html.match(/confirm each video/gi)).toHaveLength(1);
  expect(html).not.toContain("Posting on TikTok");
});
