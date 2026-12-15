// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EmailAsksSetting, RecoveryEmailsSetting } from "./email-asks";

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(async () => {
  if (root) await act(() => root?.unmount());
  root = null;
  host.remove();
  vi.unstubAllGlobals();
});

async function render(
  enabled: boolean,
  setEmailAsks: (enabled: boolean) => Promise<string | null>,
) {
  root = createRoot(host);
  await act(() =>
    root?.render(
      <EmailAsksSetting
        enabled={enabled}
        email="ada@acme.io"
        setEmailAsks={setEmailAsks}
      />,
    ),
  );
  const group = host.querySelector('[role="group"]');
  const [on, off] = group?.querySelectorAll("button") ?? [];
  if (!group || !on || !off) throw new Error("no On/Off chips");
  return { group, on, off };
}

const pressed = (button: HTMLButtonElement) =>
  button.getAttribute("aria-pressed") === "true";

describe("EmailAsksSetting", () => {
  it("is off as given, names the address and turns on with one press", async () => {
    const setEmailAsks = vi.fn(async () => null);
    const { group, on, off } = await render(false, setEmailAsks);

    expect(group.className).toBe("setting-toggle");
    expect(on.className).toBe("chip");
    expect([on.textContent, off.textContent]).toEqual(["On", "Off"]);
    expect(pressed(off)).toBe(true);
    expect(pressed(on)).toBe(false);
    expect(host.textContent).toContain("ada@acme.io");
    expect(
      host.querySelector(`#${group.getAttribute("aria-labelledby")}`)
        ?.textContent,
    ).toBe("Email me when Cuso needs me");

    await act(async () => on.click());

    expect(setEmailAsks).toHaveBeenCalledWith(true);
    expect(pressed(on)).toBe(true);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("saves nothing when the picked chip is pressed again", async () => {
    const setEmailAsks = vi.fn(async () => null);
    const { off } = await render(false, setEmailAsks);

    await act(async () => off.click());

    expect(setEmailAsks).not.toHaveBeenCalled();
  });

  it("goes back and says why when the change was refused", async () => {
    const { on, off } = await render(true, async () => "Could not save that");

    await act(async () => off.click());

    expect(pressed(on)).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Could not save that",
    );
  });
  it("stays as it was and says so when the save throws", async () => {
    const { on, off } = await render(true, async () => {
      throw new Error("session gone");
    });

    await act(async () => off.click());

    expect(pressed(on)).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "That did not save. Try again.",
    );
  });
});

describe("RecoveryEmailsSetting", () => {
  it("is on as given, names the address and turns off with one press", async () => {
    const setRecoveryEmails = vi.fn(async () => null);
    root = createRoot(host);
    await act(() =>
      root?.render(
        <RecoveryEmailsSetting
          enabled
          email="ada@acme.io"
          setRecoveryEmails={setRecoveryEmails}
        />,
      ),
    );
    const group = host.querySelector('[role="group"]');
    const [on, off] = group?.querySelectorAll("button") ?? [];
    if (!group || !on || !off) throw new Error("no On/Off chips");
    expect(pressed(on)).toBe(true);
    expect(host.textContent).toContain("ada@acme.io");
    expect(host.textContent).toContain("For every business where you hired");
    expect(host.textContent).toContain("For every business where you hired");
    expect(
      host.querySelector(`#${group.getAttribute("aria-labelledby")}`)
        ?.textContent,
    ).toBe("Reminders about unfinished steps");

    await act(async () => off.click());

    expect(setRecoveryEmails).toHaveBeenCalledWith(false);
    expect(pressed(off)).toBe(true);
  });
});
