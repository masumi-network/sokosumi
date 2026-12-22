import { notFound } from "next/navigation";

import { FixtureFrame, previewOnly } from "../../fixture-frame";
import { FixtureApp } from "../fixture-app";
import { isView, PROPOSAL_STATES } from "../fixtures";

interface AppViewPageProps {
  params: Promise<{ view: string }>;
  searchParams: Promise<{
    theme?: string | string[];
    state?: string | string[];
  }>;
}

/**
 * The signed-in app over fixture data and inert actions, so every page can be
 * looked at (and screenshotted) without Core. Local and preview deploys only.
 */
export default async function AppViewPage({
  params,
  searchParams,
}: AppViewPageProps) {
  previewOnly();
  const { view } = await params;
  if (!isView(view)) notFound();
  const { state } = await searchParams;
  return (
    <FixtureFrame searchParams={searchParams}>
      <FixtureApp
        view={view}
        state={
          state === "empty" ||
          state === "loading" ||
          state === "blocked" ||
          state === "paused" ||
          state === "stuck" ||
          state === "stopped" ||
          state === "almost" ||
          state === "unread" ||
          state === "busy" ||
          state === "quiet" ||
          state === "upgraded" ||
          state === "noted" ||
          state === "planning" ||
          state === "by-hand" ||
          state === "by-hand-paused"
            ? state
            : PROPOSAL_STATES.find((known) => known === state)
        }
      />
    </FixtureFrame>
  );
}
