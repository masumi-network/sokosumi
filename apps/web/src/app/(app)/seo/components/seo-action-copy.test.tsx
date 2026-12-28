import type { ProjectSeoAction } from "@sokosumi/core-client";
import { renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { expect, it } from "vitest";
import messages from "../../../../../messages/en.json";
import {
  useSeoActionInstructions,
  useSeoPlanStepInstructions,
} from "./seo-action-copy";

function instructions(
  before: string | null,
  target = "title",
  extra: Partial<ProjectSeoAction> = {},
) {
  const action: ProjectSeoAction = {
    id: "action-row",
    observationId: "b5efedab-c394-4ce9-a089-0979e8a18fdb",
    pageUrl: "https://example.com/",
    findingIds: [],
    title: "Fix the page title",
    why: "The title is too long",
    effort: "low",
    expectedEffect: "A full title in search",
    edit: { target, before, after: "<title>Short</title>" },
    taskId: null,
    status: "recommended",
    kind: "fix",
    evidence: [],
    ...extra,
  };
  return renderHook(() => useSeoActionInstructions(action, action.why), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
        {children}
      </NextIntlClientProvider>
    ),
  }).result.current;
}

it("copies the recorded value as it is, before the suggested change", () => {
  expect(instructions("<title>A  long\ntitle</title>")).toContain(
    "What to change: title\n\nBefore:\n<title>A  long\ntitle</title>\n\nSuggested change:\n<title>Short</title>",
  );
});

it("leaves out a blank target", () => {
  expect(instructions("<title>Old</title>", " ")).not.toContain(
    "What to change",
  );
});

it("copies a checked opening text draft with its note, and nothing for a held-back one", () => {
  const devices = ["mobile" as const];
  expect(
    instructions("<title>Old</title>", "title", {
      bodyDraft: {
        target: "opening",
        devices,
        before: "Widgets for every room.",
        after: "Example Corp makes widgets for every room.",
      },
    }),
  ).toContain(
    "This draft is only for the mobile page.\n\nCurrent opening:\nWidgets for every room.\n\nSuggested opening:\nExample Corp makes widgets for every room.\n\nSokosumi SEO checked",
  );
  expect(
    instructions("<title>Old</title>", "title", {
      bodyDraft: { target: "opening", devices, heldBack: "Names Acme." },
    }),
  ).not.toMatch(/opening|Names Acme/);
});

it("writes a step the plan names no action for from its own text alone, with its page and its check", () => {
  const step = {
    action: "Read the next audit",
    pageUrl: "https://example.com/guides/cycle-count",
    why: "It shows whether the price is right.",
    order: "It comes after the change.",
    window: "2027-01",
    queries: ["battery cycle count"],
    ideas: ["macbook cycle count by age"],
    wording: "How many cycles should a MacBook Pro battery have?",
    nextCheck: "No price finding.",
  };
  const text = renderHook(() => useSeoPlanStepInstructions(step), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
        {children}
      </NextIntlClientProvider>
    ),
  }).result.current;
  expect(text).toContain(
    [
      "Read the next audit",
      "Page: https://example.com/guides/cycle-count",
      "It shows whether the price is right.",
      "Why at this position: It comes after the change.",
      "Target month: January 2027",
      "Searches to cover: battery cycle count.",
      "Ideas to try:\nmacbook cycle count by age",
      "Suggested wording: How many cycles should a MacBook Pro battery have?",
      "How you will know it worked: No price finding.",
    ].join("\n\n"),
  );
  // Nothing the step does not say: no action, no alternative, no invention.
  expect(text).not.toMatch(
    /Expected effect|Alternative|Evidence|What to change/,
  );
});

it("keeps decision evidence readable without copying internal references", () => {
  const text = instructions(null, "title", {
    decision: {
      kind: "internal_link_opportunity",
      alternative: "Update the source article.",
      nextCheck: "Check both pages after publication.",
    },
    evidence: [
      "Guide links to /retired.",
      "c".repeat(64),
      "rankingData.page.ranked",
    ],
  });
  expect(text).toContain("Guide links to /retired.");
  expect(text).toContain(messages.App.Seo.actions.rankingEvidence);
  expect(text).not.toContain("c".repeat(64));
  expect(text).not.toContain("rankingData.page.ranked");
});

it("asks the agent for a proposal when a legacy fix has no replacement", () => {
  const copy = instructions(null, "", { edit: null });
  expect(copy).toContain("Ask before editing, publishing or spending credits.");
  expect(copy).not.toContain("Make only the approved edit");
});
