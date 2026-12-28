// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cmoOverview } from "../../test-fixtures/cmo";
import { VideoSettingsCard } from "./video-settings-card";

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

describe("VideoSettingsCard", () => {
  it("updates music, B-roll, default presenter, and default voice in Settings", async () => {
    const overview = cmoOverview({
      presenterSet: false,
      videoSettings: {
        music: true,
        broll: true,
        defaultPresenter: null,
        defaultVoice: null,
      },
    });
    const updateVideoSettings = vi.fn(async (patch) => ({
      overview: {
        ...overview,
        videoSettings: {
          music: patch.music ?? true,
          broll: patch.broll ?? true,
          defaultPresenter:
            patch.defaultPresenter !== undefined
              ? patch.defaultPresenter
              : null,
          defaultVoice:
            patch.defaultVoice !== undefined ? patch.defaultVoice : null,
        },
      },
      error: null,
    }));

    await act(async () => {
      root.render(
        <VideoSettingsCard
          overview={overview}
          actions={{
            setPresenter: async () => ({ error: null }),
            clearPresenter: async () => ({ error: null }),
            updateVideoSettings,
          }}
        />,
      );
    });

    expect(host.textContent).toContain("Video and presenter");
    const musicGroup = host.querySelector('[aria-label="Background music"]');
    const musicOff = [...(musicGroup?.querySelectorAll("button") ?? [])].find(
      (btn) => btn.textContent === "Off",
    );
    await act(async () => {
      musicOff?.click();
    });
    expect(updateVideoSettings).toHaveBeenCalledWith({ music: false });
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Saved.");

    const presenterSelect = host.querySelector(
      'select[aria-label="Default presenter"]',
    ) as HTMLSelectElement | null;
    expect(presenterSelect).not.toBeNull();
    await act(async () => {
      if (presenterSelect) {
        presenterSelect.value = "jonas";
        presenterSelect.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    expect(updateVideoSettings).toHaveBeenCalledWith({
      defaultPresenter: "jonas",
    });

    const voiceSelect = host.querySelector(
      'select[aria-label="Default voice"]',
    ) as HTMLSelectElement | null;
    expect(voiceSelect).not.toBeNull();
    await act(async () => {
      if (voiceSelect) {
        voiceSelect.value = "Chris";
        voiceSelect.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    expect(updateVideoSettings).toHaveBeenCalledWith({ defaultVoice: "Chris" });
  });

  it("shows an alert when saving video settings fails", async () => {
    const overview = cmoOverview();
    const updateVideoSettings = vi.fn(async () => ({
      overview: null,
      error: "Choose a listed voice or automatic.",
    }));

    await act(async () => {
      root.render(
        <VideoSettingsCard
          overview={overview}
          actions={{ updateVideoSettings }}
        />,
      );
    });

    const brollGroup = host.querySelector('[aria-label="Hook B-roll"]');
    const brollOff = [...(brollGroup?.querySelectorAll("button") ?? [])].find(
      (btn) => btn.textContent === "Off",
    );
    await act(async () => {
      brollOff?.click();
    });

    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Choose a listed voice or automatic.",
    );
  });
});
