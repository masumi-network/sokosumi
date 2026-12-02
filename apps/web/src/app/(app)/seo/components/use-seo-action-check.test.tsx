import type {
  ProjectSeoAction,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { expect, it } from "vitest";
import messages from "../../../../../messages/en.json";
import { seoTestObservation, seoTestWorkspace } from "./seo-test-fixture";
import {
  type SeoActionCheckModel,
  useSeoActionCheck,
} from "./use-seo-action-check";

const OBSERVATION = "5b0f4c1e-4a55-4a43-9a41-0f2f4f7f2b10";
const FINDING = `${OBSERVATION}:f1`;

const action: ProjectSeoAction = {
  id: "a1",
  observationId: OBSERVATION,
  pageUrl: "https://example.com/",
  findingIds: [FINDING],
  title: "Add a title",
  why: "The page has no title.",
  effort: "low",
  expectedEffect: "Search results name the page.",
  edit: null,
  taskId: null,
  status: "recommended",
  kind: "fix",
  evidence: [],
};

/** The page of the fix holds the owner's one check, in the given state. */
function fixCheck(
  activeCheck: Pick<
    NonNullable<ProjectSeoWorkspace["activeCheck"]>,
    "status" | "needsAttention"
  >,
) {
  const workspace = seoTestWorkspace();
  const observation = seoTestObservation(workspace);
  workspace.observations = [observation];
  workspace.findings = [
    {
      id: FINDING,
      observationId: OBSERVATION,
      pageUrl: "https://example.com/",
      device: null,
      rowId: "O-02",
      title: "Missing title",
      severity: "major",
      evidence: [],
      sourceRef: "",
      observedAt: observation.observedAt,
    },
  ];
  workspace.activeCheck = {
    analysisId: "check",
    kind: "page_check",
    pageIds: [workspace.pages[0].id],
    createdAt: new Date("2026-01-02T12:00:00Z"),
    taskId: "task",
    ...activeCheck,
  };
  const model: SeoActionCheckModel = {
    data: workspace,
    checkInFlight: () => false,
    operationKey: (input) => input,
    execute: async () => true,
    trackFixCheck: () => {},
  };
  const { target, checking, attention, blocked } = renderHook(
    () => useSeoActionCheck(action, model),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
          {children}
        </NextIntlClientProvider>
      ),
    },
  ).result.current;
  return { ok: target.ok, checking, attention, blocked };
}

it("does not say a failed check of the fix's page is checking it", () => {
  expect(fixCheck({ status: "running", needsAttention: false })).toEqual({
    ok: true,
    checking: true,
    attention: null,
    blocked: true,
  });
  // Core may send a failed check without the attention flag: it still waits for its owner.
  for (const needsAttention of [true, false])
    expect(fixCheck({ status: "failed", needsAttention })).toEqual({
      ok: true,
      checking: false,
      attention: { taskId: "task", status: "failed" },
      blocked: true,
    });
});
