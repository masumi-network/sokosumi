// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ShareDialog } from "./share-dialog";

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
});

describe("ShareDialog", () => {
  it("shows the personal pricing share URL, counts, and copies to clipboard", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const onClose = vi.fn();

    await act(async () =>
      root.render(
        <ShareDialog
          referral={{
            referralCode: "cmo_abc123",
            shareUrl: "https://www.cmo.xyz/pricing?ref=cmo_abc123",
            referralsCount: 4,
            rewardedCount: 2,
          }}
          loading={false}
          error={null}
          onRetry={() => {}}
          onClose={onClose}
        />,
      ),
    );

    expect(container.textContent).toContain("both get a month free");
    expect(
      container.querySelector<HTMLInputElement>("#share-referral-url")?.value,
    ).toBe("https://www.cmo.xyz/pricing?ref=cmo_abc123");
    expect(container.textContent).toContain("4");
    expect(container.textContent).toContain("2");

    const copyBtn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Copy link"),
    );
    await act(async () => {
      copyBtn?.click();
    });
    expect(writeText).toHaveBeenCalledWith(
      "https://www.cmo.xyz/pricing?ref=cmo_abc123",
    );
    expect(container.textContent).toContain("Copied");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
