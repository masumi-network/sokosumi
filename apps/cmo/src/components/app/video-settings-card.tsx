"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { useState, useTransition } from "react";
import { AGENT_NAME } from "../../lib/agent";
import {
  type CmoVideoSettings,
  resolvedVideoSettings,
  STOCK_PRESENTERS,
  VOICEOVER_VOICES,
} from "../../lib/video-settings";
import { PresenterCard } from "../onboarding/presenter-card";

export type UpdateVideoSettings = (
  settings: Partial<CmoVideoSettings>,
) => Promise<{ overview: CmoOverview | null; error: string | null }>;

export interface VideoSettingsActions {
  setPresenter?: (photo: string) => Promise<{ error: string | null }>;
  clearPresenter?: () => Promise<{ error: string | null }>;
  updateVideoSettings?: UpdateVideoSettings;
}

interface VideoSettingsCardProps {
  overview: CmoOverview;
  actions: VideoSettingsActions;
  onChange?: (overview: CmoOverview) => void;
}

/**
 * Talking and short video controls in Settings: presenter selfie consent,
 * background music, hook B-roll, default presenter, and default voice.
 * Changes apply to new videos and regenerated visuals.
 */
export function VideoSettingsCard({
  overview,
  actions,
  onChange,
}: VideoSettingsCardProps) {
  const initial = resolvedVideoSettings(overview);
  const [settings, setSettings] = useState<CmoVideoSettings>(initial);
  const [presenterSet, setPresenterSet] = useState(overview.presenterSet);
  const [prevOverviewKey, setPrevOverviewKey] = useState(
    `${overview.presenterSet}:${JSON.stringify(initial)}`,
  );
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  const overviewKey = `${overview.presenterSet}:${JSON.stringify(initial)}`;
  if (overviewKey !== prevOverviewKey) {
    setPrevOverviewKey(overviewKey);
    setSettings(initial);
    setPresenterSet(overview.presenterSet);
  }

  function applyPatch(patch: Partial<CmoVideoSettings>) {
    if (!actions.updateVideoSettings) return;
    const optimistic: CmoVideoSettings = { ...settings, ...patch };
    setSettings(optimistic);
    setError(null);
    setSaved(false);
    startSaving(async () => {
      try {
        const result = await actions.updateVideoSettings?.(patch);
        if (!result || result.error) {
          setSettings(initial);
          setError(
            result?.error ?? "Could not save your video settings. Try again.",
          );
          return;
        }
        if (result.overview) {
          onChange?.(result.overview);
          setSettings(resolvedVideoSettings(result.overview));
        }
        setSaved(true);
      } catch {
        setSettings(initial);
        setError("Could not save your video settings. Try again.");
      }
    });
  }

  const hasPresenterActions = Boolean(
    actions.setPresenter && actions.clearPresenter,
  );
  const hasVideoActions = Boolean(actions.updateVideoSettings);
  if (!hasPresenterActions && !hasVideoActions) return null;

  return (
    <section className="card">
      <h3>Video and presenter</h3>
      <p className="muted">
        Choose how {AGENT_NAME} makes your talking videos and shorts. Changes
        apply to new videos and regenerated visuals.
      </p>
      {hasPresenterActions && actions.setPresenter && actions.clearPresenter ? (
        <PresenterCard
          embedded
          initiallySet={presenterSet}
          onSet={async (photo) => {
            const result = await actions.setPresenter!(photo);
            if (!result.error) setPresenterSet(true);
            return result;
          }}
          onClear={async () => {
            const result = await actions.clearPresenter!();
            if (!result.error) setPresenterSet(false);
            return result;
          }}
        />
      ) : null}
      {hasVideoActions ? (
        <ul className="list">
          <li className="li video-setting-row">
            <span className="grow">
              <b>Background music</b>
              <br />
              <span className="note">
                Light instrumental music under talking videos.
              </span>
            </span>
            <span
              className="video-setting-toggle"
              role="group"
              aria-label="Background music"
            >
              <button
                type="button"
                className="chip"
                aria-pressed={settings.music}
                disabled={saving}
                onClick={() => {
                  if (!settings.music) applyPatch({ music: true });
                }}
              >
                On
              </button>
              <button
                type="button"
                className="chip"
                aria-pressed={!settings.music}
                disabled={saving}
                onClick={() => {
                  if (settings.music) applyPatch({ music: false });
                }}
              >
                Off
              </button>
            </span>
          </li>
          <li className="li video-setting-row">
            <span className="grow">
              <b>Hook B-roll</b>
              <br />
              <span className="note">
                Opening visual clip behind the first lines of talking videos.
              </span>
            </span>
            <span
              className="video-setting-toggle"
              role="group"
              aria-label="Hook B-roll"
            >
              <button
                type="button"
                className="chip"
                aria-pressed={settings.broll}
                disabled={saving}
                onClick={() => {
                  if (!settings.broll) applyPatch({ broll: true });
                }}
              >
                On
              </button>
              <button
                type="button"
                className="chip"
                aria-pressed={!settings.broll}
                disabled={saving}
                onClick={() => {
                  if (settings.broll) applyPatch({ broll: false });
                }}
              >
                Off
              </button>
            </span>
          </li>
          <li className="li video-setting-row">
            <span className="grow">
              <label htmlFor="video-default-presenter">
                <b>Default presenter</b>
              </label>
              <br />
              <span className="note">
                Who speaks in new talking videos when a post does not pick one.
              </span>
            </span>
            <select
              id="video-default-presenter"
              className="video-setting-select"
              aria-label="Default presenter"
              value={settings.defaultPresenter ?? ""}
              disabled={saving}
              onChange={(event) =>
                applyPatch({
                  defaultPresenter: event.target.value || null,
                })
              }
            >
              <option value="">Automatic</option>
              <option value="owner" disabled={!presenterSet}>
                {presenterSet ? "My selfie" : "My selfie (add a photo above)"}
              </option>
              {STOCK_PRESENTERS.map((presenter) => (
                <option key={presenter.id} value={presenter.id}>
                  {presenter.label}
                </option>
              ))}
            </select>
          </li>
          <li className="li video-setting-row">
            <span className="grow">
              <label htmlFor="video-default-voice">
                <b>Default voice</b>
              </label>
              <br />
              <span className="note">
                Voice used for new talking videos and voice-overs.
              </span>
            </span>
            <select
              id="video-default-voice"
              className="video-setting-select"
              aria-label="Default voice"
              value={settings.defaultVoice ?? ""}
              disabled={saving}
              onChange={(event) =>
                applyPatch({
                  defaultVoice: event.target.value || null,
                })
              }
            >
              <option value="">Automatic</option>
              {VOICEOVER_VOICES.map((voice) => (
                <option key={voice} value={voice}>
                  {voice}
                </option>
              ))}
            </select>
          </li>
        </ul>
      ) : null}
      {saved && !error ? (
        <p className="note" role="status">
          Saved.
        </p>
      ) : null}
      {error ? (
        <p className="note" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
