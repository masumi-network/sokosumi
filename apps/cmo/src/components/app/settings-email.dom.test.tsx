// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { cmoOverview, cmoPlans } from "../../test-fixtures/cmo";
import { SettingsPage } from "./settings-page";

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
  vi.unstubAllGlobals();
});

it("turns the reminders off in Settings without touching the asks", async () => {
  const setEmailAsks = vi.fn(async () => null);
  const setRecoveryEmails = vi.fn(async () => null);
  await act(() =>
    root.render(
      <SettingsPage
        overview={cmoOverview()}
        section="notifications"
        name="Ada"
        email="ada@acme.io"
        startOver={async () => null}
        setTimeZone={async () => null}
        setEmailAsks={setEmailAsks}
        setRecoveryEmails={setRecoveryEmails}
        signOut={async () => {}}
        topUp={null}
        plans={cmoPlans}
        changePlan={async () => ({ change: null, error: null })}
        openPortal={async () => ({ url: null, error: null })}
        subscribe={async () => ({ url: null, error: null })}
        mayHire={false}
      />,
    ),
  );
  const reminders = [...host.querySelectorAll('[role="group"]')].find(
    (group) =>
      host.querySelector(`#${group.getAttribute("aria-labelledby")}`)
        ?.textContent === "Reminders about unfinished steps",
  );
  const off = [...(reminders?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Off",
  );
  if (!off) throw new Error("no reminders switch in Settings");

  await act(async () => off.click());

  expect(setRecoveryEmails).toHaveBeenCalledWith(false);
  expect(setEmailAsks).not.toHaveBeenCalled();
});
