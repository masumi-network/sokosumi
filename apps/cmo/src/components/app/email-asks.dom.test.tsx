// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EmailAsksSetting } from "./email-asks";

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
  const toggle = host.querySelector<HTMLInputElement>('input[role="switch"]');
  if (!toggle) throw new Error("no switch");
  return toggle;
}

describe("EmailAsksSetting", () => {
  it("is off as given, names the address and turns on with one press", async () => {
    const setEmailAsks = vi.fn(async () => null);
    const toggle = await render(false, setEmailAsks);

    expect(toggle.checked).toBe(false);
    expect(host.textContent).toContain("ada@acme.io");
    expect(
      host.querySelector(`label[for="${toggle.id}"]`)?.textContent,
    ).toContain("Email me when Cuso needs me");

    await act(async () => toggle.click());

    expect(setEmailAsks).toHaveBeenCalledWith(true);
    expect(toggle.checked).toBe(true);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("goes back and says why when the change was refused", async () => {
    const toggle = await render(true, async () => "Could not save that");

    await act(async () => toggle.click());

    expect(toggle.checked).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Could not save that",
    );
  });
});
