// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AdminRestart, StartOver } from "./start-over";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function ask(subscribed: boolean): Promise<string> {
  await act(async () => {
    root.render(
      <StartOver
        className="button"
        startOver={vi.fn()}
        subscribed={subscribed}
      />,
    );
  });
  await act(async () => {
    host.querySelector<HTMLButtonElement>("button")?.click();
  });
  return host.querySelector("form")?.textContent ?? "";
}

describe("StartOver", () => {
  it("tells the owner of a subscribed Cuso that the subscription ends now, without a refund, and his credits are removed", async () => {
    const text = await ask(true);

    expect(text).toContain(
      "His subscription ends now without a refund, and his credits are removed.",
    );
    expect(text).toContain("Cuso stops and his unsent posts are canceled.");
  });

  it("says nothing about a subscription for a Cuso without one", async () => {
    const text = await ask(false);

    expect(text).toContain("Cuso stops and his unsent posts are canceled.");
    expect(text).not.toContain("subscription");
    expect(text).not.toContain("refund");
  });

  it("shows the loading bar on a menu-item Start over while it runs", async () => {
    const startOver = vi.fn(() => new Promise<string | null>(() => {}));
    await act(async () => {
      root.render(
        <StartOver
          className="ob-who-item"
          startOver={startOver}
          subscribed={false}
        />,
      );
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>("button")?.click();
    });
    const submit = host.querySelector<HTMLButtonElement>(
      'button[type="submit"]',
    );
    expect(submit?.className).toBe("ob-who-item");
    await act(async () => submit?.click());

    expect(submit?.getAttribute("aria-busy")).toBe("true");
    expect(submit?.querySelector(".button-loading-bar")).not.toBeNull();
    expect(startOver).toHaveBeenCalledOnce();
  });
});

describe("AdminRestart", () => {
  it("asks for confirmation with clear copy and surfaces refusal errors", async () => {
    const adminRestart = vi.fn(async () => "Admin access required");
    await act(async () => {
      root.render(
        <AdminRestart
          className="button button-secondary button-small"
          adminRestart={adminRestart}
        />,
      );
    });

    const trigger = host.querySelector<HTMLButtonElement>("button");
    expect(trigger?.textContent).toContain("Restart from scratch (Admin)");

    await act(async () => trigger?.click());

    const form = host.querySelector("form");
    expect(form?.textContent).toContain(
      "Clears Brand Brain, strategy, and unsent posts, then restarts onboarding from scratch. Keeps the subscription, credits, connected accounts, and published posts.",
    );
    const submit = form?.querySelector<HTMLButtonElement>(
      'button[type="submit"]',
    );
    expect(submit?.textContent).toContain("Restart from scratch");

    await act(async () => submit?.click());

    expect(adminRestart).toHaveBeenCalledOnce();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Admin access required",
    );

    const cancel = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Cancel",
    );
    await act(async () => cancel?.click());
    expect(host.querySelector("form")).toBeNull();
  });
});
