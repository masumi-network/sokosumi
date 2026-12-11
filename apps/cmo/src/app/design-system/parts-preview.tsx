"use client";

import "../../components/onboarding/onboarding.css";

import { CusoStatus } from "../../components/app/cuso-status";
import { Sidebar } from "../../components/app/sidebar";
import { CusoFace } from "../../components/cuso";
import { Checklist, SkeletonTile } from "../../components/onboarding/checklist";
import {
  AssumptionChip,
  QuestionCard,
} from "../../components/onboarding/questions";
import { StepMarkers } from "../../components/onboarding/step-markers";
import { GoalBlock, SidePanel, Tile } from "../../components/onboarding/tiles";
import { AGENT_NAME } from "../../lib/agent";
import { cmoStrategyVersion } from "../../test-fixtures/cmo";
import { overview } from "./app/fixtures";

const noop = async () => {};

const AT = new Date("2026-11-05T08:00:00Z");

/** Cuso's status card in each pose, over a clean base fixture. */
const approved = cmoStrategyVersion(AT);
const allChannels = ["linkedin", "x", "instagram", "facebook"].map(
  (provider) => ({
    id: `c-${provider}`,
    provider,
    handle: "acme",
    displayName: "Acme",
    status: "ACTIVE",
    personalProfile: false,
  }),
);
const cleanBase = {
  ...overview,
  ...approved,
  drafts: [],
  channels: allChannels,
  production: {
    ...overview.production,
    state: "ready" as const,
    parkedForChannel: [],
  },
};

const STATUS_CARDS = [
  {
    label: "Reading",
    overview: { ...cleanBase, learning: "running" as const },
  },
  {
    label: "Planning month",
    overview: {
      ...cleanBase,
      production: { ...cleanBase.production, state: "planning" as const },
    },
  },
  {
    label: "Writing posts",
    overview: {
      ...cleanBase,
      production: {
        ...cleanBase.production,
        state: "running" as const,
        written: 2,
        total: 10,
      },
    },
  },
  {
    label: "Making visuals",
    overview: {
      ...cleanBase,
      production: {
        ...cleanBase.production,
        state: "running" as const,
        written: 10,
        total: 10,
        pictured: 1,
        needPictures: 5,
      },
    },
  },
  {
    label: "Thinking",
    overview: { ...cleanBase, botStatus: "RUNNING" as const },
  },
  {
    label: "Waiting channel",
    overview: {
      ...cleanBase,
      channels: [],
    },
  },
  {
    label: "Needs you",
    overview: { ...overview, brandBrain: null, strategy: null },
  },
  {
    label: "Paused",
    overview: {
      ...cleanBase,
      production: { ...cleanBase.production, state: "stuck" as const },
    },
  },
  {
    label: "Reporting",
    overview: {
      ...cleanBase,
      updates: [{ ...cleanBase.updates[0], at: AT }],
    },
  },
  {
    label: "Done",
    overview: {
      ...cleanBase,
      updates: [],
    },
  },
];

/**
 * The composite parts the onboarding screens are built from, with small
 * static props. A client component, since the parts take handlers.
 */
export function PartsPreview() {
  return (
    <div className="ds-parts">
      <div className="ds-part">
        <p className="ds-t-small muted">Step markers</p>
        <StepMarkers current={1} reached={1} />
      </div>

      <div className="ds-part">
        <p className="ds-t-small muted">Checklist and skeleton tile</p>
        <Checklist
          items={[
            { label: "Your website", state: "done" },
            { label: "Your market and competitors", state: "working" },
            { label: "Your Brand Brain", state: "next" },
          ]}
        />
        <SkeletonTile />
      </div>

      <div className="ds-part">
        <p className="ds-t-small muted">Question card</p>
        <QuestionCard
          topic="Target customers"
          question={{ question: "Are households your largest customer group?" }}
          index={1}
          answered={[true, false, false]}
          onAnswer={noop}
          onSkip={() => {}}
        />
      </div>

      <div className="ds-part">
        <p className="ds-t-small muted">Tile, closed and open</p>
        <div className="ds-tiles">
          <Tile
            label="What you sell"
            value="Rocket Pro"
            detail="$99 a month. A rocket for teams."
            source="Source: acme.io/pricing"
          />
          <Tile
            label="Who buys"
            value="Head of product"
            detail="Wants: launches that land on the day"
            source="Source: acme.io"
            open
          />
        </div>
      </div>

      <div className="ds-part">
        <p className="ds-t-small muted">Side panel</p>
        <SidePanel title="Who buys" onClose={() => {}} source="Source: acme.io">
          <p>Teams of ten to fifty who ship a product every month.</p>
        </SidePanel>
      </div>

      <div className="ds-part">
        <p className="ds-t-small muted">Assumption chip</p>
        <AssumptionChip
          question="Is €200 a month OK for ads?"
          yes={{ onClick: () => {} }}
          other={{ label: "Change", onClick: () => {} }}
        />
      </div>

      <div className="ds-part">
        <p className="ds-t-small muted">Goal block</p>
        <GoalBlock
          label="The goal"
          goal="More demo requests"
          facts={[
            { term: "Who", value: "Product teams" },
            { term: "The offer", value: "A 14-day trial" },
            { term: "Where", value: "LinkedIn, X" },
            { term: "This month", value: "28 posts" },
          ]}
        />
      </div>

      <div className="ds-part">
        <p className="ds-t-small muted">The sidebar, as the app renders it</p>
        <div className="ds-side">
          <Sidebar
            overview={overview}
            view="strategy"
            onSelect={noop}
            name="Francis Luz"
            email="francis@acme.io"
            now={AT}
          />
        </div>
        <p className="ds-t-small muted">{AGENT_NAME} status, by pose</p>
        <div className="ds-statuses">
          {STATUS_CARDS.map((card) => (
            <div key={card.label} className="ds-stage">
              <CusoStatus
                overview={card.overview}
                view="today"
                now={AT}
                onOpen={noop}
              />
            </div>
          ))}
        </div>
      </div>

      <div className="ds-part">
        <p className="ds-t-small muted">{AGENT_NAME} profile picture sizes</p>
        <div className="ds-avatars">
          <CusoFace size={26} />
          <CusoFace size={36} />
          <CusoFace size={48} />
        </div>
      </div>
    </div>
  );
}
