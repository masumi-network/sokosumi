import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { VoicePlayer } from "./voice-player";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${key} ${Object.values(values).join(" ")}` : key,
}));

const decodeAudioData = vi.fn();
let fileCount = 0;

beforeEach(() => {
  fileCount += 1;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))),
  );
  vi.stubGlobal(
    "OfflineAudioContext",
    class {
      decodeAudioData = decodeAudioData;
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  decodeAudioData.mockReset();
});

// Decoded waveforms are cached per URL, so each test plays its own file.
function url() {
  return `https://blob.example/voice-${fileCount}.m4a`;
}

describe("VoicePlayer", () => {
  it("draws the waveform from the decoded file", async () => {
    decodeAudioData.mockResolvedValue({
      duration: 4,
      getChannelData: () => new Float32Array(80).fill(0.5),
    });
    render(<VoicePlayer url={url()} fileName="Voice.m4a" />);
    // Unplayed history downloads nothing.
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "play Voice.m4a" }));

    await waitFor(() =>
      expect(screen.getAllByTestId("voice-player-bar")).toHaveLength(40),
    );
    // Decoded length stands in until the media reports its own.
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuemax", "4");
  });

  it("shows a plain track, no bars, when the file cannot be decoded", async () => {
    decodeAudioData.mockRejectedValue(new Error("unsupported"));
    render(<VoicePlayer url={url()} fileName="Voice.weba" />);
    fireEvent.click(screen.getByRole("button", { name: "play Voice.weba" }));

    await waitFor(() => expect(decodeAudioData).toHaveBeenCalled());
    expect(screen.queryByTestId("voice-player-bar")).not.toBeInTheDocument();
    expect(screen.getByRole("slider")).toBeInTheDocument();
  });

  it("cycles playback speed 1×, 1.5×, 2×", () => {
    decodeAudioData.mockRejectedValue(new Error("skip"));
    const { container } = render(
      <VoicePlayer url={url()} fileName="Voice.m4a" />,
    );
    const audio = container.querySelector("audio") as HTMLAudioElement;
    const speed = screen.getByRole("button", { name: "speed 1" });

    fireEvent.click(speed);
    expect(audio.playbackRate).toBe(1.5);
    fireEvent.click(screen.getByRole("button", { name: "speed 1.5" }));
    expect(audio.playbackRate).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "speed 2" }));
    expect(audio.playbackRate).toBe(1);
  });

  it("shows the transcript and offers editing only with a save handler", () => {
    decodeAudioData.mockRejectedValue(new Error("skip"));
    const { rerender } = render(
      <VoicePlayer url={url()} fileName="Voice.m4a" transcript="Hi team" />,
    );
    expect(screen.getByTestId("voice-transcript")).toHaveTextContent(
      "Hi team",
    );
    expect(
      screen.queryByRole("button", { name: "editTranscript" }),
    ).not.toBeInTheDocument();

    const onSave = vi.fn(() => true);
    rerender(
      <VoicePlayer
        url={url()}
        fileName="Voice.m4a"
        transcript="Hi team"
        onSaveTranscript={onSave}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "editTranscript" }));
    const box = screen.getByRole("textbox", { name: "transcript" });
    expect(box).toHaveValue("Hi team");
    fireEvent.change(box, { target: { value: "Hi team, ship Friday" } });
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    expect(onSave).toHaveBeenCalledWith("Hi team, ship Friday");
  });

  it("keeps the dialog and the text when the save was not sent", () => {
    decodeAudioData.mockRejectedValue(new Error("skip"));
    const onSave = vi.fn(() => false);
    render(
      <VoicePlayer url={url()} fileName="Voice.m4a" onSaveTranscript={onSave} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "addTranscript" }));
    fireEvent.change(screen.getByRole("textbox", { name: "transcript" }), {
      target: { value: "Draft" },
    });
    fireEvent.click(screen.getByRole("button", { name: "save" }));

    expect(screen.getByRole("alert")).toHaveTextContent("transcriptNotSaved");
    expect(screen.getByRole("textbox", { name: "transcript" })).toHaveValue(
      "Draft",
    );
  });

  it("evicts transient fetch failures so a later play retries decoding", async () => {
    const src = url();
    vi.mocked(fetch)
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));
    decodeAudioData.mockResolvedValue({
      duration: 5,
      getChannelData: () => new Float32Array(80).fill(0.5),
    });

    const first = render(<VoicePlayer url={src} fileName="Retry.m4a" />);
    fireEvent.click(screen.getByRole("button", { name: "play Retry.m4a" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("voice-player-bar")).not.toBeInTheDocument();
    first.unmount();

    render(<VoicePlayer url={src} fileName="Retry.m4a" />);
    fireEvent.click(screen.getByRole("button", { name: "play Retry.m4a" }));
    await waitFor(() =>
      expect(screen.getAllByTestId("voice-player-bar")).toHaveLength(40),
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("resets playback and waveform state when url changes", async () => {
    decodeAudioData.mockResolvedValue({
      duration: 6,
      getChannelData: () => new Float32Array(80).fill(0.5),
    });

    const firstUrl = `${url()}?v=1`;
    const secondUrl = `${url()}?v=2`;
    const { rerender } = render(
      <VoicePlayer url={firstUrl} fileName="One.m4a" />,
    );
    fireEvent.click(screen.getByRole("button", { name: "play One.m4a" }));
    await waitFor(() =>
      expect(screen.getAllByTestId("voice-player-bar")).toHaveLength(40),
    );

    rerender(<VoicePlayer url={secondUrl} fileName="Two.m4a" />);
    expect(screen.queryByTestId("voice-player-bar")).not.toBeInTheDocument();
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuemax", "0");
  });
});
