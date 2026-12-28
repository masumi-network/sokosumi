"use client";

import type { CmoMeasurement } from "@sokosumi/core-client";
import { ArrowRight, ChartLine, Search } from "lucide-react";
import { useState } from "react";
import { useFormStatus } from "react-dom";

import { AGENT_NAME } from "../../lib/agent";
import {
  GOOGLE_SOURCES,
  type GoogleSource,
  googleAuditScope,
  missingGoogleSources,
} from "../../lib/google-setup";
import { StatusText } from "../status";
import { SubmitButton } from "../submit-button";

const labels = {
  google_analytics: {
    Icon: ChartLine,
    name: "Google Analytics",
    detail: "Which visits turn into signups or sales",
  },
  google_search_console: {
    Icon: Search,
    name: "Google Search Console",
    detail: "Which searches bring people to your site",
  },
};

export function GoogleSetupFields({
  sources,
  initial = GOOGLE_SOURCES,
  onDismiss,
  searchConsoleMismatch,
  onShareSearch,
}: {
  searchConsoleMismatch?: boolean;
  onShareSearch?: () => Promise<void>;
  sources?: CmoMeasurement[];
  initial?: readonly GoogleSource[] | undefined;
  onDismiss?: () => void;
}) {
  const [choices, setChoices] = useState(initial);
  const { pending } = useFormStatus();
  const available = sources ? missingGoogleSources(sources) : GOOGLE_SOURCES;
  const selected = available.filter((provider) => choices.includes(provider));
  const audit = googleAuditScope(selected, sources);
  const starting = !sources;
  const seo = !!sources && !onDismiss;
  const reuse = audit && selected.length === 0 && onShareSearch;
  return (
    <div className="ob-google">
      <fieldset className="ob-google-sources" disabled={pending}>
        <legend className="sr-only">Google connections</legend>
        <div className="ob-google-intro">
          <strong>Connect your Google data</strong>
          <p>
            {available.length === 2
              ? `For the best results, connect both so ${AGENT_NAME} can compare search traffic with signups and sales.`
              : searchConsoleMismatch
                ? "Choose an account with access to this site."
                : available.length === 1
                  ? `${AGENT_NAME} uses your existing connection. Add the other service to see how visits compare with searches.`
                  : `${AGENT_NAME} uses your existing connections for research and reports.`}
          </p>
        </div>
        {GOOGLE_SOURCES.map((provider) => {
          const { Icon, name, detail } = labels[provider];
          const source = sources?.find((s) => s.provider === provider);
          if (sources && !source) return null;
          const checked = selected.includes(provider);
          const info = (
            <>
              <span className="ob-google-icon">
                <Icon size={18} aria-hidden="true" />
              </span>
              <span>
                <b>{name}</b>
                <small>
                  {searchConsoleMismatch && provider === "google_search_console"
                    ? source?.measures
                    : detail}
                </small>
              </span>
            </>
          );
          if (!available.includes(provider))
            return (
              <div className="ob-google-row" key={provider}>
                {info}
                {source?.status === "connected" ? (
                  <StatusText>Connected</StatusText>
                ) : (
                  <small>Managed by the original Cuso</small>
                )}
              </div>
            );
          return (
            <label key={provider} className="ob-google-row">
              {info}
              <input
                type="checkbox"
                name="setupGoogle"
                value={provider}
                aria-label={name}
                checked={checked}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setChoices((current) =>
                    checked
                      ? [...current, provider]
                      : current.filter((item) => item !== provider),
                  );
                }}
              />
            </label>
          );
        })}
        <small className="ob-google-hint" role="status">
          {audit && (selected.length || reuse)
            ? "SEO Bot uses connected data for this site’s audits. Your team can see the results."
            : selected.length
              ? "You’ll approve access on Google."
              : seo
                ? "Select a service to connect."
                : available.length
                  ? "You can connect later in SEO."
                  : "No further approval needed."}
        </small>
      </fieldset>
      <div className="ob-google-actions">
        {reuse ? (
          <SubmitButton className="button" formAction={reuse}>
            Use connected account
          </SubmitButton>
        ) : starting || selected.length > 0 ? (
          <SubmitButton className="button" name="startSetup">
            {selected.length
              ? starting
                ? "Connect Google and start"
                : "Connect Google"
              : "Start reading"}
            <ArrowRight size={16} aria-hidden="true" />
          </SubmitButton>
        ) : null}
        {onDismiss ? (
          <button type="button" className="ob-link" onClick={onDismiss}>
            Back to setup
          </button>
        ) : starting && selected.length ? (
          <SubmitButton className="ob-link" name="skipGoogle">
            Start without Google
          </SubmitButton>
        ) : null}
      </div>
    </div>
  );
}
