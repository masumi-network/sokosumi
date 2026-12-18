// @vitest-environment happy-dom

import type { CmoOverview } from "@sokosumi/core-client";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { overview } from "../app/design-system/app/fixtures";
import { AlexaApprovedBadge } from "./alexa-approved-badge";
import { CalendarPage } from "./app/calendar-page";
import type { DraftActions } from "./app/draft-post";

vi.mock("motion/react", () => {
  const plain =
    (Tag: "div" | "aside") =>
    ({
      initial: _initial,
      animate: _animate,
      exit: _exit,
      transition: _transition,
      ...rest
    }: Record<string, unknown>) => <Tag {...rest} />;
  return {
    AnimatePresence: ({ children }: { children: ReactNode }) => children,
    motion: { div: plain("div"), aside: plain("aside") },
  };
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function drafts(): DraftActions {
  return {
    approve: vi.fn(async () => null),
    decline: vi.fn(async () => null),
    edit: vi.fn(async () => null),
    tikTokCreator: async () => ({ creator: null, error: null }),
  };
}

describe("AlexaApprovedBadge on CMO Calendar", () => {
  it("renders Alexa avatar and label", async () => {
    await act(async () => root.render(<AlexaApprovedBadge />));
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe("/images/alexa.jpg");
    expect(container.textContent).toContain(
      "Alexa-Approved · Reviewed by our human CMO",
    );
  });

  it("says she edited the post when she changed its words", async () => {
    await act(async () => root.render(<AlexaApprovedBadge edited />));
    expect(container.textContent).toBe(
      "Alexa-Approved · Edited by our human CMO",
    );
  });

  it("shows Alexa-Approved badge on approved calendar cards and in the open sheet", async () => {
    const firstEntry = overview.strategy?.calendar.find(
      (entry) => entry.status === "scheduled" && entry.draft,
    );
    expect(firstEntry).toBeDefined();
    const key = firstEntry!.socialPostId ?? firstEntry!.id;
    const withApproval: CmoOverview = {
      ...overview,
      humanApprovals: {
        [key]: {
          reviewerName: "Alexa",
          approvedAt: new Date("2026-12-14T10:00:00.000Z"),
        },
      },
    };

    await act(async () =>
      root.render(
        <CalendarPage
          overview={withApproval}
          drafts={drafts()}
          onAsk={async () => {}}
          initialOpenId={firstEntry!.id}
          now={new Date("2026-10-12T10:00:00.000Z")}
        />,
      ),
    );

    // The card shows her face alone and names the review for a screen reader.
    const stamp = container.querySelector(".cal-card + .alexa-stamp");
    expect(stamp?.getAttribute("aria-label")).toBe(
      "Alexa-Approved · Reviewed by our human CMO",
    );
    expect(stamp?.querySelector("img")?.getAttribute("src")).toBe(
      "/images/alexa.jpg",
    );
    expect(container.querySelector(".cal-card .alexa-stamp")).toBeNull();
    // The open sheet spells it out.
    expect(container.querySelector(".alexa-badge")?.textContent).toBe(
      "Alexa-Approved · Reviewed by our human CMO",
    );
  });
});
