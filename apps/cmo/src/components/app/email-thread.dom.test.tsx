// @vitest-environment happy-dom

import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { fixtureActions } from "../../app/design-system/app/fixture-app";
import type { CusoMessage } from "../../lib/chat-messages";
import { cmoOverview } from "../../test-fixtures/cmo";
import { CmoApp } from "./cmo-app";
import { preloadViewsInTurn } from "./view-chunks";

vi.mock("next/dynamic", () => import("@sokosumi/lazy-chunk/next-dynamic-test"));
beforeAll(async () => {
  await nextDynamicLoaded();
  await preloadViewsInTurn();
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const emailed: CusoMessage = {
  id: "e1",
  fromCuso: false,
  author: "Ada",
  content: "Subject: Next week\n\nCan you plan next week's posts?",
  createdAt: "2026-12-10T09:00:00.000Z",
  byEmail: true,
  replies: [
    {
      id: "e2",
      fromCuso: true,
      author: "Cuso",
      content: "Here are three posts for next week.",
      createdAt: "2026-12-10T09:02:00.000Z",
      byEmail: false,
    },
    {
      id: "e3",
      fromCuso: false,
      author: "Ada",
      content: "Make the second one shorter.",
      createdAt: "2026-12-10T09:10:00.000Z",
      byEmail: true,
    },
  ],
};

const typed: CusoMessage = {
  id: "c1",
  fromCuso: false,
  author: "Ada",
  content: "Typed in the chat.",
  createdAt: "2026-12-10T10:00:00.000Z",
  byEmail: false,
};

it("marks an emailed message and folds its thread's replies under it", () => {
  act(() =>
    root.render(
      <CmoApp
        overview={cmoOverview()}
        messages={[emailed, typed]}
        name="Ada"
        email="ada@acme.io"
        initialView="chat"
        actions={fixtureActions}
      />,
    ),
  );

  const root1 = [...host.querySelectorAll(".msg")].find((message) =>
    message.textContent?.includes("Can you plan next week's posts?"),
  );
  expect(root1?.querySelector(".meta")?.textContent).toContain("by email");
  const typedMessage = [...host.querySelectorAll(".msg")].find((message) =>
    message.textContent?.includes("Typed in the chat."),
  );
  expect(typedMessage?.querySelector(".meta-via")).toBeNull();

  const thread = root1?.querySelector<HTMLDetailsElement>(
    "details.email-thread",
  );
  expect(thread?.open).toBe(false);
  expect(thread?.querySelector("summary")?.textContent).toBe("2 replies");
  const replies = [
    ...(thread?.querySelectorAll(".email-thread-body > .msg") ?? []),
  ];
  expect(replies.map((reply) => reply.textContent)).toEqual([
    expect.stringContaining("Here are three posts for next week."),
    expect.stringContaining("Make the second one shorter."),
  ]);
  expect(replies[1]?.querySelector(".meta-via")?.textContent).toBe("by email");
  // A reply shows only in its fold, never again in the chat.
  expect(host.textContent?.split("Make the second one shorter.").length).toBe(
    2,
  );
});
