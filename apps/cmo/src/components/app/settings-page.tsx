"use client";

import type { CmoOverview, CmoSubscriptionPlan } from "@sokosumi/core-client";
import { AGENT_NAME } from "../../lib/agent";
import { cusoSubscribed } from "../../lib/cuso-subscribed";
import { strategyApproved } from "../../lib/strategy";
import { hostOf } from "../brand-profile";
import { SiteDisclosures } from "../site-disclosures";
import { AdminRestart, StartOver } from "../start-over";
import type { StartTopUp } from "../top-up";
import { ConnectAgentCard } from "./connect-agent-card";
import { CreditsCard } from "./credits-card";
import {
  EmailAsksSetting,
  RecoveryEmailsSetting,
  type SaveEmailChoice,
} from "./email-asks";
import type { Section } from "./settings-layout";
import {
  type ChangePlan,
  type OpenPortal,
  SubscriptionCard,
} from "./subscription-card";
import { type SetTimeZone, TimeZoneSetting } from "./time-zone";
import {
  type VideoSettingsActions,
  VideoSettingsCard,
} from "./video-settings-card";

export function SettingsPage({
  section,
  overview,
  name,
  email,
  startOver,
  adminRestart,
  mayHire = false,
  setTimeZone,
  setEmailAsks,
  setRecoveryEmails,
  signOut,
  topUp,
  plans,
  loadPlans,
  changePlan,
  openPortal,
  subscribe,
  videoSettings,
  onChange,
}: {
  overview: CmoOverview;
  name: string;
  email: string;
  startOver: () => Promise<string | null>;
  /** Platform admin in-place restart; rendered only when `overview.canAdminRestart` is true. */
  adminRestart?: () => Promise<string | null>;
  /** The person may hire another Cuso; without it the offer is left out. */
  mayHire?: boolean;
  setTimeZone: SetTimeZone;
  setEmailAsks: SaveEmailChoice;
  setRecoveryEmails: SaveEmailChoice;
  signOut: () => Promise<void>;
  /** The top-up checkout, or null when this Cuso may not top up. */
  topUp: StartTopUp | null;
  /** The CMO plans; read only for a viewer who may change the plan. */
  plans: CmoSubscriptionPlan[] | null;
  loadPlans?: () => Promise<CmoSubscriptionPlan[] | null>;
  changePlan: ChangePlan;
  openPortal: OpenPortal;
  /** Starts the CMO plan checkout. */
  subscribe: StartTopUp;
  section: Section;
  /** Talking/short video and presenter photo controls. */
  videoSettings?: VideoSettingsActions;
  onChange?: (overview: CmoOverview) => void;
}) {
  return (
    <div className="page-body">
      {section === "billing" ? (
        <>
          <SubscriptionCard
            billing={overview.billing}
            plans={plans}
            loadPlans={loadPlans}
            changePlan={changePlan}
            openPortal={openPortal}
            subscribe={subscribe}
          />
          <CreditsCard billing={overview.billing} topUp={topUp} />
        </>
      ) : null}
      {section === "cuso" ? (
        <>
          {videoSettings ? (
            <VideoSettingsCard
              overview={overview}
              actions={videoSettings}
              onChange={onChange}
            />
          ) : null}
          <section className="card">
            <h3>What {AGENT_NAME} does when</h3>
            <p className="muted">
              Everything here works from your strategy and starts once you
              approve it. The nightly learning runs from day one.
            </p>
            <TimeZoneSetting
              timeZone={overview.timeZone}
              setTimeZone={setTimeZone}
            />
            <ul className="list">
              {overview.routines
                // The reminder is for a strategy waiting; once approved it never runs.
                .filter(
                  (routine) =>
                    !(
                      routine.key === "cmo-strategy-nudge" &&
                      strategyApproved(overview)
                    ),
                )
                .map((routine) => (
                  <li key={routine.key} className="li routine">
                    <span className="grow">
                      <b>{routine.name}</b>
                      <br />
                      <span className="note">{routine.description}</span>
                    </span>
                    <span className="note num">
                      {routine.when}
                      {routine.nextRunAt ? (
                        <>
                          <br />
                          Next:{" "}
                          {formatRoutineRun(
                            routine.nextRunAt,
                            routine.timezone,
                          )}
                        </>
                      ) : null}
                    </span>
                  </li>
                ))}
            </ul>
          </section>
        </>
      ) : null}
      {section === "notifications" && overview.emailAsks.available ? (
        <section className="card">
          <h3>Email</h3>
          <EmailAsksSetting
            key={`asks-${overview.emailAsks.enabled}`}
            enabled={overview.emailAsks.enabled}
            email={email}
            setEmailAsks={setEmailAsks}
          />
          <RecoveryEmailsSetting
            key={`reminders-${overview.emailAsks.recoveryEmails}`}
            enabled={overview.emailAsks.recoveryEmails}
            email={email}
            setRecoveryEmails={setRecoveryEmails}
          />
        </section>
      ) : null}
      {section === "integrations" ? (
        <ConnectAgentCard businessName={overview.businessName} />
      ) : null}
      {section === "account" ? (
        <>
          {mayHire ? (
            <section className="card">
              <h3>Another website</h3>
              <p className="muted">
                Hire another {AGENT_NAME} for a different website. This one
                keeps working.
              </p>
              <a
                className="button button-secondary button-small"
                href="/?hire=1"
              >
                Hire {AGENT_NAME} for another website
              </a>
            </section>
          ) : null}
          <section className="card">
            <h3>Account</h3>
            <div className="li">
              <span className="grow">
                {name}
                <br />
                <span className="note">{email}</span>
              </span>
              <form action={signOut}>
                <button
                  type="submit"
                  className="button button-secondary button-small"
                >
                  Sign out
                </button>
              </form>
            </div>
          </section>
          <SiteDisclosures />
          {overview.canAdminRestart && adminRestart ? (
            <section className="card">
              <h3>Restart from scratch (Admin)</h3>
              <p className="muted">
                Clears Brand Brain, strategy, and unsent posts, then restarts
                onboarding from scratch. Keeps the subscription, credits,
                connected accounts, and published posts.
              </p>
              <AdminRestart
                className="button button-secondary button-small"
                adminRestart={adminRestart}
              />
            </section>
          ) : null}
          <section className="card">
            <h3>Stop this {AGENT_NAME}</h3>
            <p className="muted">
              Starting over ends {AGENT_NAME}'s work for{" "}
              {hostOf(overview.websiteUrl)} for good: he stops and his unsent
              posts are canceled. You then hire him again from the start.
            </p>
            <StartOver
              className="button button-secondary button-small"
              startOver={startOver}
              subscribed={cusoSubscribed(overview)}
            />
          </section>
        </>
      ) : null}
    </div>
  );
}

function formatRoutineRun(at: Date | string, timeZone: string | null): string {
  return new Date(at).toLocaleString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    ...(timeZone ? { timeZone } : {}),
  });
}
