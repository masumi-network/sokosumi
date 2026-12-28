// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShareStrategyButton } from "./share-strategy-button";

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
  vi.unstubAllGlobals();
});

describe("ShareStrategyButton", () => {
  it("mints a public strategy share link and copies it to the clipboard", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const onShare = vi.fn(async () => ({
      shareUrl: "https://app.cmo.xyz/share/strategy/abc.sig",
      error: null,
    }));

    await act(async () => {
      root.render(<ShareStrategyButton onShare={onShare} />);
    });

    const button = container.querySelector("button");
    expect(button?.textContent).toContain("Share strategy");
    // A quiet link next to the actions, never as heavy as Approve.
    expect(button?.classList.contains("button-ghost")).toBe(true);

    await act(async () => {
      button?.click();
    });

    expect(onShare).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(
      "https://app.cmo.xyz/share/strategy/abc.sig",
    );
    expect(container.textContent).toContain("Link copied");
  });

  it("shows the link inline when clipboard write is unavailable", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: vi.fn(async () => {
          throw new Error("denied");
        }),
      },
      configurable: true,
    });
    const onShare = vi.fn(async () => ({
      shareUrl: "https://app.cmo.xyz/share/strategy/abc.sig",
      error: null,
    }));

    await act(async () => {
      root.render(<ShareStrategyButton onShare={onShare} />);
    });

    await act(async () => {
      container.querySelector("button")?.click();
    });

    expect(container.textContent).toContain(
      "https://app.cmo.xyz/share/strategy/abc.sig",
    );
  });
});
