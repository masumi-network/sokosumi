// @vitest-environment happy-dom

import type { CmoOverview } from "@sokosumi/core-client";
import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { fixtureActions } from "../../app/design-system/app/fixture-app";
import type { CusoMessage } from "../../lib/chat-messages";
import { cmoOverview, cmoStrategyVersion } from "../../test-fixtures/cmo";
import { CmoApp, type CmoAppActions } from "./cmo-app";
import { preloadViewsInTurn } from "./view-chunks";

// The app's pages load on their own chunks; here they are in before the first
// render, and warm, so a page shows in the same pass.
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

/** A promise the test settles by hand. */
function later<T>() {
  let settle!: (value: T) => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<T>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  return { promise, settle, fail };
}

function render(
  overview: CmoOverview,
  actions: Partial<CmoAppActions>,
  initialView: "today" | "calendar" | "chat" = "chat",
  viewerId?: string,
) {
  act(() =>
    root.render(
      <CmoApp
        overview={overview}
        viewerId={viewerId}
        messages={[]}
        name="Ada"
        email="ada@acme.io"
        initialView={initialView}
        actions={{ ...fixtureActions, ...actions }}
      />,
    ),
  );
}

function type(text: string, composing = false) {
  const box = host.querySelector<HTMLTextAreaElement>(".composer textarea");
  if (!box) throw new Error("No composer");
  act(() => {
    const set = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    set?.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => {
    box.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        isComposing: composing,
      }),
    );
  });
  return box;
}

const thread = () => host.querySelector(".thread")?.textContent ?? "";

const stored: CusoMessage = {
  id: "sent-1",
  fromCuso: false,
  author: "Ada",
  content: "Post about the launch",
  createdAt: new Date().toISOString(),
};

it.each([".nav-chat", ".chat-bubble"])(
  "keeps both counts through search and clears them after reading via %s",
  async (trigger) => {
    const overview = cmoOverview();
    const reply = { ...stored, id: "reply", fromCuso: true, author: "Cuso" };
    const markChatRead = vi.fn(async () => true);
    const loadApp = vi.fn(async () => ({
      overview: { ...overview, chatUnreadCount: 2, chatRoomRevision: "second" },
      messages: [reply],
    }));
    render(
      { ...overview, chatUnreadCount: 1 },
      { loadApp, markChatRead },
      "today",
    );
    const badges = () =>
      Array.from(
        host.querySelectorAll(".chat-count [aria-hidden]"),
        (node) => node.textContent,
      );
    expect(badges()).toEqual(["+1", "+1"]);
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true }),
      );
    });
    expect(badges()).toEqual(["+2", "+2"]);
    expect(markChatRead).not.toHaveBeenCalled();
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true }),
      );
    });
    const click = async (selector: string) => {
      await act(async () => host.querySelector<HTMLElement>(selector)?.click());
    };
    await click(trigger);
    expect(markChatRead).toHaveBeenCalledTimes(1);
    expect(markChatRead).toHaveBeenCalledWith("second");
    expect(badges()).toEqual([]);
    await click(".chat-dock-action[aria-label='Close chat']");
    expect(badges()).toEqual([]);
  },
);

it.each([".nav-chat", ".chat-bubble"])(
  "ignores the backlog and keeps viewed replies clear across stale polls and reloads via %s",
  async (trigger) => {
    const viewer = crypto.randomUUID();
    const history = Array.from({ length: 35 }, (_, i) => 35 - i);
    const snapshot = (arrivals: number[]) => ({
      ...cmoOverview(),
      chatUnreadAt: arrivals,
      chatUnreadCount: arrivals.length,
      chatRoomRevision: String(arrivals[0]),
    });
    let overview = snapshot(history);
    const markChatRead = vi.fn(async () => false);
    const actions = {
      markChatRead,
      loadApp: async () => ({
        overview,
        messages: [{ ...stored, id: "reply", fromCuso: true, author: "Cuso" }],
      }),
    };
    const badges = () =>
      Array.from(
        host.querySelectorAll(".chat-count [aria-hidden]"),
        (node) => node.textContent,
      );
    const refresh = async () => {
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
    };
    const click = async (selector: string) => {
      const button = host.querySelector<HTMLElement>(selector);
      expect(button).toBeTruthy();
      await act(async () => button?.click());
    };
    render(overview, actions, "today", viewer);
    expect(badges()).toEqual([]);
    expect(markChatRead).not.toHaveBeenCalled();
    overview = snapshot([36, ...history]);
    await refresh();
    expect(badges()).toEqual(["+1", "+1"]);
    await click(trigger);
    expect(markChatRead).toHaveBeenCalledWith("36");
    overview = snapshot([37, 36, ...history]);
    await refresh();
    expect(markChatRead).toHaveBeenCalledWith("37");
    await click(
      trigger === ".nav-chat"
        ? ".nav-main a"
        : ".chat-dock-action[aria-label='Close chat']",
    );
    await refresh();
    expect(badges()).toEqual([]);
    act(() => root.unmount());
    root = createRoot(host);
    overview = snapshot([38, 37, 36, ...history]);
    render(overview, actions, "today", viewer);
    expect(badges()).toEqual(["+1", "+1"]);
    // A read on another device can shrink the count while a new reply arrives.
    overview = snapshot([39, 38]);
    await refresh();
    expect(badges()).toEqual(["+2", "+2"]);
  },
);

it("keeps a visible reply clear when storage is full and the read fails", async () => {
  const overview = {
    ...cmoOverview(),
    chatUnreadAt: [36, 35],
    chatUnreadCount: 2,
    chatRoomRevision: "second",
  };
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key.startsWith("cmo-chat-seen:") ? "35" : null),
    setItem: () => {
      throw new DOMException("Storage full", "QuotaExceededError");
    },
  });
  render(
    overview,
    {
      loadApp: async () => ({
        overview,
        messages: [{ ...stored, fromCuso: true }],
      }),
      markChatRead: async () => false,
    },
    "today",
    "reader",
  );
  const button = host.querySelector<HTMLButtonElement>(".chat-bubble");
  expect(button?.getAttribute("aria-label")).toBe(
    "Chat with Cuso, 1 new message",
  );
  await act(async () => button?.click());
  await act(async () => button?.click());
  expect(button?.getAttribute("aria-label")).toBe("Chat with Cuso");
});

it("does not acknowledge a reply when chat closes before the thread arrives", async () => {
  const overview = {
    ...cmoOverview(),
    chatUnreadCount: 1,
    chatRoomRevision: "first",
  };
  const load = later<Awaited<ReturnType<CmoAppActions["loadApp"]>>>();
  const markChatRead = vi.fn(async () => true);
  render(overview, { loadApp: () => load.promise, markChatRead }, "today");
  const button = host.querySelector<HTMLButtonElement>(".chat-bubble");
  act(() => button?.click());
  act(() => button?.click());
  await act(async () => load.settle({ overview, messages: [stored] }));
  expect(markChatRead).not.toHaveBeenCalled();
  expect(button?.getAttribute("aria-label")).toBe(
    "Chat with Cuso, 1 new message",
  );
});

it("shows the message the moment it is sent, then Cuso at work once it is in", async () => {
  const sending = later<CusoMessage | null>();
  render(cmoOverview(), { sendMessage: () => sending.promise });

  const box = type("Post about the launch");
  expect(box.value).toBe("");
  expect(thread()).toContain("Post about the launch");
  expect(thread()).toContain("Sending…");
  expect(host.querySelector(".thread .working")).toBeNull();

  await act(async () => sending.settle(stored));
  expect(thread()).not.toContain("Sending…");
  expect(thread().match(/Post about the launch/g)).toHaveLength(1);
  expect(host.querySelector(".thread .working")?.textContent).toContain(
    "Cuso is working",
  );
});

it("puts a message that did not send back in the box, and out of the thread", async () => {
  const sending = later<CusoMessage | null>();
  render(cmoOverview(), { sendMessage: () => sending.promise });

  const box = type("Post about the launch");
  await act(async () => sending.fail(new Error("down")));
  expect(box.value).toBe("Post about the launch");
  expect(thread()).not.toContain("Post about the launch");
  expect(host.textContent).toContain("Your message didn't send. Try again.");
});

it("keeps the next draft when a delayed send fails", async () => {
  const sending = later<CusoMessage | null>();
  render(cmoOverview(), { sendMessage: () => sending.promise });
  type("First message");
  const box = type("Next draft");
  await act(async () => sending.fail(new Error("down")));
  expect(box.value).toBe("Next draft");
  const recover = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Insert unsent text",
  );
  act(() => recover?.click());
  expect(box.value).toBe("First message\n\nNext draft");
});

it("does not send Enter used to accept a composition", () => {
  const sendMessage = vi.fn();
  render(cmoOverview(), { sendMessage });
  expect(type("東京", true).value).toBe("東京");
  expect(sendMessage).not.toHaveBeenCalled();
});

it("reads the app in one call, and never starts a read while one is still out", async () => {
  const reading = later<Awaited<ReturnType<CmoAppActions["loadApp"]>>>();
  const loadApp = vi.fn(() => reading.promise);
  render(cmoOverview(), { loadApp });

  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(loadApp).toHaveBeenCalledTimes(1);

  await act(async () =>
    reading.settle({ overview: cmoOverview(), messages: [], work: [] }),
  );
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(loadApp).toHaveBeenCalledTimes(2);
});

it("takes no second message while one is still sending: Enter waits like the button", async () => {
  const sending = later<CusoMessage | null>();
  const sendMessage = vi.fn(() => sending.promise);
  render(cmoOverview(), { sendMessage });

  type("Post about the launch");
  const box = type("And one for Friday");
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(box.value).toBe("And one for Friday");
  expect(thread()).toContain("Post about the launch");
  expect(thread()).not.toContain("And one for Friday");

  await act(async () => sending.settle(stored));
  expect(thread()).toContain("Post about the launch");
});

it("tells Cuso the page a message is sent from", async () => {
  const sendMessage = vi.fn(async () => stored);
  render(cmoOverview(), { sendMessage }, "calendar");
  await act(async () =>
    host
      .querySelector(".chat-bubble")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  await act(async () => {
    type("Move this to Friday");
  });
  expect(sendMessage).toHaveBeenLastCalledWith(
    "Move this to Friday",
    expect.objectContaining({ title: "Calendar", path: "/calendar" }),
  );
});

it("sends no page from the chat page: the chat is all that is on it", async () => {
  const sendMessage = vi.fn(async () => stored);
  render(cmoOverview(), { sendMessage }, "chat");
  await act(async () => {
    type("What is next?");
  });
  expect(sendMessage).toHaveBeenLastCalledWith("What is next?", null);
});

it("replays an in-flight Chat refresh interrupted by sending a message", async () => {
  const overview = cmoOverview();
  const stale =
    Promise.withResolvers<Awaited<ReturnType<CmoAppActions["loadApp"]>>>();
  const loadApp = vi
    .fn<CmoAppActions["loadApp"]>()
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce({ overview, messages: [stored], work: [] });
  render(overview, { loadApp, sendMessage: async () => stored }, "calendar");

  const chat = host.querySelector<HTMLButtonElement>(".chat-bubble");
  expect(chat?.getAttribute("aria-label")).toBe("Chat with Cuso");
  await act(async () =>
    chat?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  expect(loadApp).toHaveBeenCalledTimes(1);

  await act(async () => {
    type(stored.content);
  });
  expect(thread()).toContain(stored.content);
  expect(loadApp).toHaveBeenCalledTimes(1);

  await act(async () =>
    stale.resolve({
      overview,
      messages: [{ ...stored, id: "stale", content: "Stale thread snapshot" }],
      work: [],
    }),
  );
  expect(loadApp).toHaveBeenCalledTimes(2);
  expect(loadApp).toHaveBeenLastCalledWith(
    expect.objectContaining({ view: "chat" }),
  );
  expect(thread()).toContain(stored.content);
  expect(thread()).not.toContain("Stale thread snapshot");
});

it.each(["today", "calendar", "chat"] as const)(
  "uses Core’s counts on %s even when production calls all active work ready",
  (view) => {
    const data = cmoOverview(cmoStrategyVersion(new Date("2026-11-01")));
    render(
      {
        ...data,
        production: {
          ...data.production,
          state: "ready",
          ready: 2,
          total: 2,
          publishing: {
            scheduled: 0,
            scheduledChannels: [],
            written: 2,
            waitingChannels: ["x"],
            draftId: "a",
            paused: 6,
            pausedChannels: ["instagram", "linkedin"],
            needsApproval: 0,
          },
        },
      },
      {},
      view,
    );
    if (view === "calendar") {
      const bar = host.querySelector(".cal-status-bar")!;
      expect(bar.textContent).toContain("0 scheduled");
      expect(bar.textContent).toContain("2 written");
      expect(bar.textContent).toContain("6 paused");
      expect(bar.textContent).toContain("Connect channels");
      expect(bar.textContent).not.toContain("View draft");
    } else {
      const status = host.querySelector(".publishing")!;
      expect(
        [...status.querySelectorAll("dt")].map((dt) => dt.textContent),
      ).toEqual(["0 scheduled", "2 written", "6 paused"]);
      expect(status.textContent).toContain("Nothing will post automatically.");
      expect(status.textContent).toContain("Copy now or connect X.");
      expect(status.textContent).not.toContain("View draft");
    }
    expect(host.textContent).not.toMatch(
      /2 of 2 ready|Your month is ready|each one on its day|Each goes out/,
    );
  },
);

it("keeps the working indicator visible while a chat-started picture is still being made and another message sits beneath it", () => {
  const overview = cmoOverview({
    ...cmoStrategyVersion(new Date("2026-11-01T09:00:00Z")),
    hiredAt: new Date("2026-11-01T09:00:00Z"),
    botStatus: "IDLE",
  });
  act(() =>
    root.render(
      <CmoApp
        overview={overview}
        messages={[
          {
            id: "msg-after",
            fromCuso: false,
            author: "Ada",
            content: "Any update?",
            createdAt: "2026-11-02T10:01:00.000Z",
          },
        ]}
        work={[
          {
            id: "work-img-1",
            kind: "image",
            state: "making",
            at: new Date("2026-11-02T10:00:00Z"),
            title: "Survey graphic",
            url: null,
            by: null,
            text: null,
            readable: false,
            files: [],
            table: null,
            people: [],
            total: null,
            steps: [],
            turnId: null,
            sourceTurnId: "turn-1",
          },
        ]}
        name="Ada"
        email="ada@acme.io"
        initialView="chat"
        actions={fixtureActions}
      />,
    ),
  );
  expect(host.querySelector(".thread .working")?.textContent).toContain(
    "Making your picture",
  );
});
