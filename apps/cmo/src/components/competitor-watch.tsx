"use client";

import type {
  CmoCompetitors,
  ProjectCompetitor,
  ProjectCompetitorCreate,
} from "@sokosumi/core-client";
import { useCallback, useId, useState } from "react";
import type { CompetitorResult } from "../app/cmo-actions";
import { useLoaded } from "../hooks/effects/use-loaded";
import { hostOf } from "./brand-profile";
import { SubmitButton } from "./submit-button";

/** A change to the list or the feed; resolves to why it was refused, or null. */
export type CompetitorChange = (
  run: () => Promise<CompetitorResult>,
) => Promise<string | null>;

const FAILED = "That didn't go through. Try again.";

export function useCompetitors(
  loadCompetitors: () => Promise<CmoCompetitors | null>,
): {
  data: CmoCompetitors | null;
  failed: boolean;
  reload: () => void;
  /** Runs a change and shows its result; why it did not go through comes back. */
  change: CompetitorChange;
} {
  const {
    value: data,
    setValue: setData,
    failed,
    reload,
  } = useLoaded(loadCompetitors);

  const change: CompetitorChange = useCallback(
    async (run) => {
      const result = await run().catch(() => ({
        competitors: null,
        error: FAILED,
      }));
      if (result.competitors) setData(result.competitors);
      return result.error;
    },
    [setData],
  );

  return { data, failed, reload, change };
}

/** What the watch list needs: read it, and add, change or remove one. */
export interface WatchActions {
  loadCompetitors: () => Promise<CmoCompetitors | null>;
  addCompetitor: (input: ProjectCompetitorCreate) => Promise<CompetitorResult>;
  updateCompetitor: (
    id: string,
    input: ProjectCompetitorCreate,
  ) => Promise<CompetitorResult>;
  removeCompetitor: (id: string) => Promise<CompetitorResult>;
}

const FIELDS = [
  ["name", "Name", "Calendly"],
  ["websiteUrl", "Website", "calendly.com"],
  ["pricingUrl", "Pricing page", "calendly.com/pricing"],
  ["instagramHandle", "Instagram", "@calendly"],
  ["facebookHandle", "Facebook Page", "calendly"],
] as const satisfies readonly (readonly [
  keyof ProjectCompetitorCreate,
  string,
  string,
])[];

type Draft = Record<(typeof FIELDS)[number][0], string>;

function draftOf(competitor?: ProjectCompetitor): Draft {
  return {
    name: competitor?.name ?? "",
    websiteUrl: competitor?.websiteUrl ?? "",
    pricingUrl: competitor?.pricingUrl ?? "",
    instagramHandle: competitor?.instagramHandle ?? "",
    facebookHandle: competitor?.facebookHandle ?? "",
  };
}

interface CompetitorFormProps {
  competitor?: ProjectCompetitor;
  /** Resolves to why it was refused, or null once saved. */
  save: (input: ProjectCompetitorCreate) => Promise<string | null>;
  cancel?: () => void;
}

function CompetitorForm({ competitor, save, cancel }: CompetitorFormProps) {
  const id = useId();
  const [draft, setDraft] = useState(() => draftOf(competitor));
  const [refused, setRefused] = useState<string | null>(null);
  return (
    <form
      className="comp-form"
      action={async () => {
        setRefused(null);
        setRefused(
          await save({
            name: draft.name,
            websiteUrl: draft.websiteUrl || null,
            pricingUrl: draft.pricingUrl || null,
            instagramHandle: draft.instagramHandle || null,
            facebookHandle: draft.facebookHandle || null,
          }),
        );
      }}
    >
      {FIELDS.map(([key, label, placeholder]) => (
        <div key={key} className="field">
          <label htmlFor={`${id}-${key}`}>{label}</label>
          <input
            id={`${id}-${key}`}
            value={draft[key]}
            placeholder={placeholder}
            required={key === "name"}
            maxLength={key === "name" ? 80 : 200}
            autoCapitalize={key === "name" ? "words" : "none"}
            onChange={(event) =>
              setDraft({ ...draft, [key]: event.target.value })
            }
          />
        </div>
      ))}
      {refused ? (
        <p className="alert" role="alert">
          {refused}
        </p>
      ) : null}
      <div className="comp-form-acts">
        <SubmitButton className="button button-small">
          {competitor ? "Save" : "Add competitor"}
        </SubmitButton>
        {cancel ? (
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={cancel}
          >
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}

/** One line under a competitor's name: who added it and what is checked. */
function watchedNote(competitor: ProjectCompetitor): string {
  return [
    competitor.source === "MEMBER" ? "You added" : null,
    competitor.websiteUrl ? hostOf(competitor.websiteUrl) : "No website",
    competitor.pricingUrl ? "pricing page" : null,
    competitor.instagramHandle ? `@${competitor.instagramHandle}` : null,
    competitor.facebookHandle ? `Facebook ${competitor.facebookHandle}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

interface WatchListProps {
  data: CmoCompetitors;
  actions: WatchActions;
  change: CompetitorChange;
  /** What shows while nobody is watched. */
  empty: string;
}

/** The competitors watched, with add, edit and remove. */
export function WatchList({ data, actions, change, empty }: WatchListProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const { competitors, limit } = data;
  const full = competitors.length >= limit;
  return (
    <>
      {competitors.length === 0 ? (
        <p className="muted">{empty}</p>
      ) : (
        <ul className="list">
          {competitors.map((competitor) =>
            editing === competitor.id ? (
              <li key={competitor.id} className="li">
                <CompetitorForm
                  competitor={competitor}
                  cancel={() => setEditing(null)}
                  save={async (input) => {
                    const why = await change(() =>
                      actions.updateCompetitor(competitor.id, input),
                    );
                    if (!why) setEditing(null);
                    return why;
                  }}
                />
              </li>
            ) : (
              <li key={competitor.id} className="li">
                <span className="grow">
                  <b>{competitor.name}</b>
                  <br />
                  <span className="note">{watchedNote(competitor)}</span>
                </span>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  aria-label={`Edit ${competitor.name}`}
                  onClick={() => {
                    setRefused(null);
                    setEditing(competitor.id);
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  aria-label={`Remove ${competitor.name}`}
                  disabled={removing !== null}
                  onClick={async () => {
                    setRemoving(competitor.id);
                    setRefused(
                      await change(() =>
                        actions.removeCompetitor(competitor.id),
                      ),
                    );
                    setRemoving(null);
                  }}
                >
                  Remove
                </button>
              </li>
            ),
          )}
        </ul>
      )}
      {refused ? (
        <p className="alert" role="alert">
          {refused}
        </p>
      ) : null}
      {adding ? (
        <CompetitorForm
          cancel={() => setAdding(false)}
          save={async (input) => {
            const why = await change(() => actions.addCompetitor(input));
            if (!why) setAdding(false);
            return why;
          }}
        />
      ) : full ? (
        <p className="note">
          That is all {limit}. Remove one to watch another.
        </p>
      ) : (
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={() => {
            setRefused(null);
            setAdding(true);
          }}
        >
          Add a competitor
        </button>
      )}
    </>
  );
}

/** The watch list on its own, as the Brand Brain's Competitors tile holds it. */
export function CompetitorWatch({ actions }: { actions: WatchActions }) {
  const { data, failed, reload, change } = useCompetitors(
    actions.loadCompetitors,
  );
  if (failed) {
    return (
      <div className="comp-watch">
        <p className="muted">Your competitors did not load.</p>
        <button
          type="button"
          className="button button-secondary button-small"
          onClick={reload}
        >
          Try again
        </button>
      </div>
    );
  }
  if (!data) {
    return (
      <p className="muted comp-watch" aria-busy="true">
        Loading who I watch
      </p>
    );
  }
  return (
    <div className="comp-watch">
      <h3>Who I watch</h3>
      <WatchList
        data={data}
        actions={actions}
        change={change}
        empty="Nobody yet. Add one you know."
      />
    </div>
  );
}
