import type { SeoIntentMismatch } from "@sokosumi/core-client";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it } from "vitest";
import german from "../../../../../messages/de.json";
import { SeoIntentMismatches } from "./seo-intent-mismatches";
import { seoTestObservation, seoTestWorkspace } from "./seo-test-fixture";

afterEach(cleanup);

const copy = german.App.Seo.intentMismatches;

function finding(
  observed: string,
  severity: SeoIntentMismatch["severity"],
  confidence: SeoIntentMismatch["confidence"] = "high",
): SeoIntentMismatch {
  return {
    pageUrl: "https://example.com/",
    kind: "style",
    severity,
    confidence,
    expected: `Expected for ${observed}`,
    observed,
    impact: `Impact of ${observed}`,
    recommendation: `Fix ${observed}`,
  };
}

/** Observations newest first, as Core sends them. */
function workspaceOf(...checks: [string, SeoIntentMismatch[] | undefined][]) {
  const workspace = seoTestWorkspace();
  workspace.observations = checks.map(([kind, intentMismatches], index) => ({
    ...seoTestObservation(workspace),
    id: `check-${index}`,
    kind,
    intentMismatches,
  }));
  return workspace;
}

function show(workspace: ReturnType<typeof seoTestWorkspace>) {
  return render(
    <NextIntlClientProvider locale="de" messages={german} timeZone="UTC">
      <SeoIntentMismatches workspace={workspace} />
    </NextIntlClientProvider>,
  );
}

it("never shows an earlier audit's findings once the latest full audit has none", () => {
  const view = show(
    workspaceOf(
      ["page_check", undefined],
      ["audit_full", []],
      ["audit_full", [finding("Old finding", "high")]],
    ),
  );
  expect(view.container).toBeEmptyDOMElement();
});

it("shows the most severe and surest findings first and the rest on request", async () => {
  const user = userEvent.setup();
  show(
    workspaceOf([
      "audit_full",
      [
        finding("Low", "low"),
        finding("Medium", "medium"),
        finding("High unsure", "high", "low"),
        finding("High sure", "high"),
      ],
    ]),
  );
  const region = screen.getByRole("region", { name: copy.title });
  const rows = () => within(region).getAllByRole("listitem");
  expect(
    rows().map((row) => row.querySelector("[lang=en]")?.textContent),
  ).toEqual(["High sure", "High unsure", "Medium"]);
  // Field names follow the reader; the audit's sentences stay English.
  const first = within(rows()[0]);
  expect(first.getByText(copy.kind.style)).toBeInTheDocument();
  expect(first.getByText(copy.severity.high)).toBeInTheDocument();
  expect(first.getByText(copy.confidence.high)).toBeInTheDocument();
  await user.click(first.getByText("High sure"));
  expect(first.getByText(copy.recommendation)).toBeVisible();
  expect(first.getByText("Fix High sure")).toHaveAttribute("lang", "en");
  expect(first.getByRole("link")).toHaveAttribute(
    "href",
    "https://example.com/",
  );

  await user.click(
    screen.getByRole("button", { name: "1 weiteren Befund anzeigen" }),
  );
  expect(rows()).toHaveLength(4);
});
