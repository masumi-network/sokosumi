// @vitest-environment happy-dom

import { nextDynamicLoaded } from "@sokosumi/lazy-chunk/next-dynamic-test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { fixtureActions } from "../../app/design-system/app/fixture-app";
import { cmoOverview } from "../../test-fixtures/cmo";
import { CmoApp, type CmoAppActions } from "./cmo-app";
import { preloadViewsInTurn } from "./view-chunks";

vi.mock("next/dynamic", () => import("@sokosumi/lazy-chunk/next-dynamic-test"));
beforeAll(async () => {
  await nextDynamicLoaded();
  await preloadViewsInTurn();
});

const URL_1 =
  "https://store1.public.blob.vercel-storage.com/users/u1/chats/01a0f500-0000-7000-8000-000000000001/01a0f500-0000-7000-8000-000000000002.png";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView = vi.fn();
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function render(actions: Partial<CmoAppActions>, chatPictures = true) {
  act(() =>
    root.render(
      <CmoApp
        overview={{ ...cmoOverview(), chatPictures }}
        messages={[]}
        name="Ada"
        email="ada@acme.io"
        initialView="chat"
        actions={{ ...fixtureActions, ...actions }}
      />,
    ),
  );
}

function pick(...files: File[]) {
  const field = host.querySelector<HTMLInputElement>(
    '.composer input[type="file"]',
  );
  if (!field) throw new Error("No picture field");
  Object.defineProperty(field, "files", { value: files, configurable: true });
  act(() => {
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

const picture = (name = "team.png", type = "image/png") =>
  new File(["pic"], name, { type });

async function send() {
  await act(async () =>
    host.querySelector<HTMLButtonElement>(".composer .send")?.click(),
  );
}

const previews = () => host.querySelectorAll(".composer-pictures li").length;
const alert = () =>
  [...host.querySelectorAll('.composer-wrap [role="alert"]')]
    .map((node) => node.textContent)
    .join(" ");

/** A paste into the box or a drop on the chat, carrying these files and text. */
function carry(
  type: "paste" | "drop",
  target: Element | null,
  files: File[],
  text = "",
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(
    event,
    type === "paste" ? "clipboardData" : "dataTransfer",
    {
      value: { files, types: ["Files"], getData: () => text },
    },
  );
  act(() => {
    target?.dispatchEvent(event);
  });
  return event;
}

const box = () => host.querySelector(".composer textarea");

it("shows no picture button for a Cuso whose version cannot work with them", () => {
  render({}, false);
  expect(host.querySelector(".composer-add")).toBeNull();
});

it("says so when a picture is pasted or dropped for a Cuso who cannot see it", () => {
  render({}, false);
  const pasted = carry("paste", box(), [picture("screenshot.png")]);
  expect(pasted.defaultPrevented).toBe(true);
  expect(previews()).toBe(0);
  expect(alert()).toContain("Cuso can't see pictures yet");
  const dropped = carry("drop", host.querySelector(".scroll.chat"), [
    picture("screenshot.png"),
  ]);
  // Not opened in the tab in place of the app.
  expect(dropped.defaultPrevented).toBe(true);
  expect(previews()).toBe(0);
});

it("takes a pasted screenshot and one dropped on the chat", () => {
  render({});
  carry("paste", box(), [picture("screenshot.png")]);
  carry("drop", host.querySelector(".scroll.chat"), [picture("second.png")]);
  expect(previews()).toBe(2);
});

it("leaves a paste with text to the box", () => {
  render({});
  const pasted = carry("paste", box(), [picture("cells.png")], "A1\tB1");
  expect(pasted.defaultPrevented).toBe(false);
  expect(previews()).toBe(0);
});

it("uploads a picture and sends it, with or without words", async () => {
  const uploadChatPicture = vi.fn(async () => ({
    picture: { name: "team.png", url: URL_1 },
    error: null,
  }));
  const sendMessage = vi.fn(async () => null);
  render({ uploadChatPicture, sendMessage });
  pick(picture());
  expect(previews()).toBe(1);
  await send();
  expect(uploadChatPicture).toHaveBeenCalledWith("team.png", btoa("pic"));
  expect(sendMessage).toHaveBeenCalledWith(`![team.png](${URL_1})`, null);
  expect(previews()).toBe(0);
});

it("removes a picked picture", () => {
  render({});
  pick(picture());
  act(() =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Remove team.png"]')
      ?.click(),
  );
  expect(previews()).toBe(0);
});

it("refuses other files and a fifth picture, and says why", () => {
  render({});
  pick(picture("deck.pdf", "application/pdf"));
  expect(previews()).toBe(0);
  expect(alert()).toContain("PNG, JPEG or WebP");
  pick(...Array.from({ length: 5 }, (_, i) => picture(`${i}.png`)));
  expect(previews()).toBe(4);
  expect(alert()).toContain("up to 4 pictures");
});

it("puts pictures back with the reason when one is refused, and sends nothing", async () => {
  const sendMessage = vi.fn(async () => null);
  render({
    uploadChatPicture: async () => ({ picture: null, error: "Too large." }),
    sendMessage,
  });
  pick(picture());
  await send();
  expect(sendMessage).not.toHaveBeenCalled();
  expect(previews()).toBe(1);
  expect(alert()).toContain("Too large.");
});

it("holds a message back while put-back pictures make it more than four", async () => {
  let fail: (reason: Error) => void = () => undefined;
  const sendMessage = vi
    .fn(async (): Promise<null> => null)
    .mockImplementationOnce(
      () =>
        new Promise<null>((_, reject) => {
          fail = reject;
        }),
    );
  render({
    uploadChatPicture: async (name) => ({
      picture: { name, url: URL_1 },
      error: null,
    }),
    sendMessage,
  });
  pick(...Array.from({ length: 4 }, (_, i) => picture(`${i}.png`)));
  await send();
  pick(picture("late.png"));
  await act(async () => fail(new Error("offline")));
  // None is dropped without a word, and none goes out that Cuso cannot see.
  expect(previews()).toBe(5);
  expect(alert()).toContain("Remove some to send");
  act(() => {
    host
      .querySelector("form.composer")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(sendMessage).toHaveBeenCalledTimes(1);
  act(() =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Remove late.png"]')
      ?.click(),
  );
  await send();
  expect(sendMessage).toHaveBeenCalledTimes(2);
});

it("does not upload a picture again when only the message failed", async () => {
  const uploadChatPicture = vi.fn(async () => ({
    picture: { name: "team.png", url: URL_1 },
    error: null,
  }));
  const sendMessage = vi
    .fn(async (): Promise<null> => null)
    .mockRejectedValueOnce(new Error("offline"));
  render({ uploadChatPicture, sendMessage });
  pick(picture());
  await send();
  expect(previews()).toBe(1);
  await send();
  expect(uploadChatPicture).toHaveBeenCalledTimes(1);
  expect(sendMessage).toHaveBeenCalledTimes(2);
});
