// @vitest-environment happy-dom

import type { CmoOverview } from "@sokosumi/core-client";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { overview } from "../app/design-system/app/fixtures";
import { AlexaBadge, type AlexaReview, alexaReviewOf } from "./alexa-badge";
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

const approved: AlexaReview = { kind: "approved", reviewerName: "Alexa" };

describe("AlexaBadge", () => {
  it("shows her face and what she did, and says who she is once pressed", async () => {
    await act(async () =>
      root.render(<AlexaBadge review={approved} visual="picture" />),
    );
    const button = container.querySelector("button.alexa-badge");
    expect(button?.querySelector("img")?.getAttribute("src")).toBe(
      "/images/alexa.jpg",
    );
    expect(button?.textContent).toBe(
      "Alexa-Approved · Reviewed by our human CMO",
    );
    // A press (a tap on a phone, Enter on a keyboard) opens the note.
    const note = container.querySelector(".alexa-note");
    expect(button?.getAttribute("popovertarget")).toBe(note?.id);
    expect(note?.getAttribute("popover")).toBe("auto");
    expect(note?.textContent).toBe(
      "Alexa, our human CMO, checked this post's words and picture before posting.",
    );
  });

  it("says she rewrote the words when she edited the post", async () => {
    await act(async () =>
      root.render(
        <AlexaBadge review={{ ...approved, edited: true }} visual="video" />,
      ),
    );
    expect(container.querySelector(".alexa-badge")?.textContent).toBe(
      "Alexa-Approved · Edited by our human CMO",
    );
    expect(container.querySelector(".alexa-note")?.textContent).toBe(
      "Alexa, our human CMO, checked this post's words and video before posting. She rewrote the words.",
    );
  });

  it.each([
    [
      "copy",
      "Alexa asked for new words",
      "Alexa, our human CMO, sent this post back for new words. Cuso is writing them, then she checks the post once more.",
    ],
    [
      "visual",
      "Alexa asked for a new picture",
      "Alexa, our human CMO, sent this post back for a new picture. Cuso is making it, then she checks the post once more.",
    ],
    [
      "both",
      "Alexa asked for new words and a new picture",
      "Alexa, our human CMO, sent this post back for new words and a new picture. Cuso is making them, then she checks the post once more.",
    ],
  ] as const)(
    "says why a post she sent back for %s changes",
    async (target, label, explanation) => {
      await act(async () =>
        root.render(
          <AlexaBadge
            review={{ kind: "requested", reviewerName: "Alexa", target }}
          />,
        ),
      );
      expect(container.querySelector(".alexa-badge")?.textContent).toBe(label);
      expect(container.querySelector(".alexa-note")?.textContent).toBe(
        explanation,
      );
    },
  );
});

describe("alexaReviewOf", () => {
  it("reads an approval or a request under the post's id or the entry's", () => {
    const overview = {
      humanApprovals: {
        "post-1": { reviewerName: "Alexa", approvedAt: new Date(0) },
      },
      humanReviewRequests: {
        e2: { reviewerName: "Alexa", target: "copy" as const },
      },
    };
    expect(
      alexaReviewOf(overview, { id: "e1", socialPostId: "post-1" }),
    ).toEqual({ kind: "approved", reviewerName: "Alexa", edited: undefined });
    expect(
      alexaReviewOf(overview, { id: "e2", socialPostId: "post-2" }),
    ).toEqual({ kind: "requested", reviewerName: "Alexa", target: "copy" });
    expect(alexaReviewOf(overview, { id: "e3" })).toBeNull();
  });
});

describe("Alexa on the CMO Calendar", () => {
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
      humanReviewRequests: {},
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

    // The card shows her face alone, a button a tap or a key opens, and
    // names the review for a screen reader.
    const stamp = container.querySelector(
      "button.cal-card + button.alexa-stamp",
    );
    expect(stamp?.getAttribute("aria-label")).toBe(
      "Alexa-Approved · Reviewed by our human CMO",
    );
    expect(stamp?.querySelector("img")?.getAttribute("src")).toBe(
      "/images/alexa.jpg",
    );
    expect(stamp?.nextElementSibling?.id).toBe(
      stamp?.getAttribute("popovertarget"),
    );
    expect(container.querySelector(".cal-card .alexa-stamp")).toBeNull();
    // The open sheet spells it out.
    expect(container.querySelector(".alexa-badge")?.textContent).toBe(
      "Alexa-Approved · Reviewed by our human CMO",
    );
    // The header says once who Alexa is.
    expect(container.querySelector(".alexa-loop-note")?.textContent).toBe(
      "Alexa, our human CMO, checks each post before it goes out. Her face on a post shows what she did.",
    );
  });

  it("shows a post Alexa sent back, and what she asked for", async () => {
    const entry = overview.strategy?.calendar.find(
      (item) => item.status === "scheduled" && item.draft,
    );
    const key = entry!.socialPostId ?? entry!.id;
    await act(async () =>
      root.render(
        <CalendarPage
          overview={{
            ...overview,
            humanApprovals: {},
            humanReviewRequests: {
              [key]: { reviewerName: "Alexa", target: "both" },
            },
          }}
          drafts={drafts()}
          onAsk={async () => {}}
          now={new Date("2026-10-12T10:00:00.000Z")}
        />,
      ),
    );
    const stamps = container.querySelectorAll(".alexa-stamp");
    expect(stamps).toHaveLength(1);
    expect(stamps[0]?.getAttribute("data-kind")).toBe("requested");
    expect(stamps[0]?.getAttribute("aria-label")).toMatch(
      /^Alexa asked for new words and a new (picture|video)$/,
    );
  });
});
