import { writeFileSync } from "node:fs";
import { FileSourceKind } from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  emitCoreWarningMock,
  envState,
  driveHeadMock,
  driveReadUrlMock,
  loadLiveResourcesMock,
  readStudioBlobTokenMock,
  studioPutMock,
  readStoredAssetBytesMock,
  submitToQueueMock,
  fetchQueueStatusMock,
  fetchQueueResultMock,
  uploadReferenceMock,
  downloadMediaMock,
  runFfmpegMock,
  readFfmpegLogMock,
} = vi.hoisted(() => ({
  emitCoreWarningMock: vi.fn(),
  envState: {
    FAL_KEY: "test-fal-key" as string | undefined,
    CMO_VIDEO_MUSIC: "on" as "on" | "off",
  },
  driveHeadMock: vi.fn(),
  driveReadUrlMock: vi.fn(),
  loadLiveResourcesMock: vi.fn(),
  readStudioBlobTokenMock: vi.fn(),
  studioPutMock: vi.fn(),
  readStoredAssetBytesMock: vi.fn(),
  submitToQueueMock: vi.fn(),
  fetchQueueStatusMock: vi.fn(),
  fetchQueueResultMock: vi.fn(),
  uploadReferenceMock: vi.fn(),
  downloadMediaMock: vi.fn(),
  runFfmpegMock: vi.fn(),
  readFfmpegLogMock: vi.fn(),
}));

vi.mock("@/config/env", () => ({ getEnv: () => envState }));
vi.mock("@/lib/drive-blob", () => ({
  driveHead: driveHeadMock,
  driveReadUrl: driveReadUrlMock,
}));
vi.mock("@/lib/evlog", () => ({ emitCoreWarning: emitCoreWarningMock }));
vi.mock("@/lib/image-studio/blob-store", () => ({
  readStudioBlobToken: readStudioBlobTokenMock,
  studioPut: studioPutMock,
}));
vi.mock("@/services/file-search.service", () => ({
  loadLiveResources: loadLiveResourcesMock,
}));
vi.mock("@/services/image-studio-assets.service", () => ({
  readStoredAssetBytes: readStoredAssetBytesMock,
}));
vi.mock("@/lib/image-studio/fal-client", () => ({
  submitToQueue: submitToQueueMock,
  fetchQueueStatus: fetchQueueStatusMock,
  fetchQueueResult: fetchQueueResultMock,
  uploadReference: uploadReferenceMock,
  downloadMedia: downloadMediaMock,
}));
vi.mock("@/lib/ffmpeg", () => ({
  runFfmpeg: runFfmpegMock,
  readFfmpegLog: readFfmpegLogMock,
}));

import { CreativeBudgetLedger } from "./cmo-creative-harness.service";
import {
  brandMusicBedPath,
  ensureBrandMusicBedForProject,
  generateShortVideoHeyGenClips,
  type HeyGenClip,
  loadHarnessBrandVideos,
  planHeyGenClips,
  refuseHeyGenClips,
} from "./cmo-short-video-audio.service";

describe("cmo-short-video-audio.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    envState.FAL_KEY = "test-fal-key";
    envState.CMO_VIDEO_MUSIC = "on";
    readStudioBlobTokenMock.mockReturnValue("studio-token");
    studioPutMock.mockResolvedValue({ pathname: "stored" });
  });

  it("retries an empty HeyGen download and reuses the successful beat without billing it twice", async () => {
    vi.useFakeTimers();
    try {
      const input = {
        portraitPng: Buffer.from("portrait"),
        voiceoverMp3: Buffer.from("speech"),
        voiceoverDurationSec: 10,
        talkingWindows: [
          { beatIndex: 0, startSec: 0, durationSec: 3 },
          { beatIndex: 2, startSec: 6, durationSec: 3 },
        ],
        clipCache: new Map<string, HeyGenClip>(),
      };
      runFfmpegMock.mockImplementation(async (args: string[]) => {
        writeFileSync(args.at(-1)!, "slice");
      });
      uploadReferenceMock.mockResolvedValue("https://fal.media/ref");
      submitToQueueMock.mockResolvedValue({
        kind: "queued",
        requestId: "clip",
      });
      fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
      fetchQueueResultMock.mockResolvedValue({
        kind: "media",
        media: [{ url: "https://fal.media/clip.mp4" }],
      });
      downloadMediaMock
        .mockResolvedValueOnce({ bytes: Buffer.from("first") })
        .mockResolvedValueOnce({ bytes: Buffer.alloc(0) })
        .mockResolvedValueOnce({ bytes: Buffer.from("second") });
      const first = generateShortVideoHeyGenClips(input);
      await vi.advanceTimersByTimeAsync(4_000);
      const partial = await first;
      expect(partial.clips.size).toBe(1);
      expect(partial.costUsd).toBeCloseTo(0.4);
      expect([...input.clipCache.values()]).toContainEqual({
        requestId: "clip",
        url: "https://fal.media/clip.mp4",
        costUsd: 0.2,
      });
      const next = generateShortVideoHeyGenClips(input);
      await vi.advanceTimersByTimeAsync(4_000);
      const retried = await next;
      expect([...retried.clips.values()]).toEqual([
        Buffer.from("first"),
        Buffer.from("second"),
      ]);
      expect(retried.costUsd).toBe(0);
      expect(submitToQueueMock).toHaveBeenCalledTimes(2);
      expect(fetchQueueResultMock).toHaveBeenCalledTimes(2);
      expect(downloadMediaMock).toHaveBeenCalledTimes(3);
      expect(runFfmpegMock).toHaveBeenCalledWith(
        expect.arrayContaining(["-af", "apad"]),
        expect.any(Object),
      );
      const sliceArgs = runFfmpegMock.mock.calls[0]?.[0] as string[];
      expect(sliceArgs.indexOf("-t")).toBeGreaterThan(sliceArgs.indexOf("-i"));
      const endBeatPlan = planHeyGenClips({
        voiceoverMp3: input.voiceoverMp3,
        voiceoverDurationSec: 10,
        talkingWindows: [{ beatIndex: 2, startSec: 7, durationSec: 3 }],
        clipCache: new Map(),
      });
      const endSlice = [...endBeatPlan.windows.values()][0]!;
      expect(endSlice.sliceDur).toBeCloseTo(3.45, 2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["queued", "uncertain", "rejected"])(
    "keeps a %s submission from being blindly repeated during repair",
    async (kind) => {
      vi.useFakeTimers();
      try {
        const input = {
          portraitPng: Buffer.from("portrait"),
          voiceoverMp3: Buffer.from("speech"),
          voiceoverDurationSec: 10,
          talkingWindows: [{ beatIndex: 0, startSec: 0, durationSec: 3 }],
          clipCache: new Map<string, HeyGenClip>(),
        };
        runFfmpegMock.mockImplementation(async (args: string[]) => {
          writeFileSync(args.at(-1)!, "slice");
        });
        uploadReferenceMock.mockResolvedValue("https://fal.media/ref");
        submitToQueueMock
          .mockResolvedValueOnce({ kind, requestId: "existing" })
          .mockResolvedValue({ kind: "queued", requestId: "retry" });
        fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
        if (kind === "queued") {
          fetchQueueStatusMock.mockResolvedValueOnce({ kind: "not_found" });
        }
        fetchQueueResultMock.mockResolvedValue({
          kind: "media",
          media: [{ url: "https://fal.media/clip.mp4" }],
        });
        downloadMediaMock.mockResolvedValue({ bytes: Buffer.from("clip") });
        const first = generateShortVideoHeyGenClips(input);
        await vi.advanceTimersByTimeAsync(4_000);
        expect((await first).costUsd).toBe(0);
        const retry = generateShortVideoHeyGenClips(input);
        await vi.advanceTimersByTimeAsync(4_000);
        expect((await retry).costUsd).toBe(kind === "uncertain" ? 0 : 0.2);
        expect(submitToQueueMock).toHaveBeenCalledTimes(
          kind === "rejected" ? 2 : 1,
        );
        if (kind === "queued") {
          expect(fetchQueueStatusMock).toHaveBeenLastCalledWith(
            expect.objectContaining({ requestId: "existing" }),
          );
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("orders a failed HeyGen clip once more, and no more than that", async () => {
    vi.useFakeTimers();
    try {
      const input = {
        portraitPng: Buffer.from("portrait"),
        voiceoverMp3: Buffer.from("speech"),
        voiceoverDurationSec: 10,
        talkingWindows: [{ beatIndex: 0, startSec: 0, durationSec: 3 }],
        clipCache: new Map<string, HeyGenClip>(),
      };
      runFfmpegMock.mockImplementation(async (args: string[]) => {
        writeFileSync(args.at(-1)!, "slice");
      });
      uploadReferenceMock.mockResolvedValue("https://fal.media/ref");
      submitToQueueMock
        .mockResolvedValueOnce({ kind: "queued", requestId: "one" })
        .mockResolvedValue({ kind: "queued", requestId: "two" });
      fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
      fetchQueueResultMock
        .mockResolvedValueOnce({ kind: "error", message: "no face" })
        .mockResolvedValue({
          kind: "media",
          media: [{ url: "https://fal.media/clip.mp4" }],
        });
      downloadMediaMock.mockResolvedValue({ bytes: Buffer.from("clip") });
      const made = generateShortVideoHeyGenClips(input);
      await vi.advanceTimersByTimeAsync(8_000);
      expect(await made).toEqual({
        clips: new Map([[0, Buffer.from("clip")]]),
        costUsd: 0.2,
      });

      submitToQueueMock.mockClear();
      input.clipCache.clear();
      fetchQueueResultMock.mockResolvedValue({
        kind: "error",
        message: "no face",
      });
      for (let render = 0; render < 2; render++) {
        const failed = generateShortVideoHeyGenClips(input);
        await vi.advanceTimersByTimeAsync(8_000);
        expect((await failed).clips.size).toBe(0);
      }
      expect(submitToQueueMock).toHaveBeenCalledTimes(2);

      // A status fal will not show says nothing about the job.
      submitToQueueMock.mockClear();
      input.clipCache.clear();
      fetchQueueStatusMock.mockResolvedValue({ kind: "error", message: "403" });
      const unreadable = generateShortVideoHeyGenClips(input);
      await vi.advanceTimersByTimeAsync(8_000);
      expect((await unreadable).clips.size).toBe(0);
      expect(submitToQueueMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("orders a clip whose presenter stands still once more, then leaves the beat without it", async () => {
    vi.useFakeTimers();
    try {
      const input = {
        portraitPng: Buffer.from("portrait"),
        voiceoverMp3: Buffer.from("speech"),
        voiceoverDurationSec: 10,
        talkingWindows: [{ beatIndex: 0, startSec: 0, durationSec: 3 }],
        clipCache: new Map<string, HeyGenClip>(),
      };
      runFfmpegMock.mockImplementation(async (args: string[]) => {
        writeFileSync(args.at(-1)!, "slice");
      });
      const frozen = [
        "  Duration: 00:00:03.45, start: 0.000000, bitrate: 99 kb/s",
        "[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 0.4",
        "[freezedetect @ 0x1] lavfi.freezedetect.freeze_duration: 1.6",
        "[freezedetect @ 0x1] lavfi.freezedetect.freeze_end: 2",
      ].join("\n");
      readFfmpegLogMock.mockResolvedValue(frozen);
      uploadReferenceMock.mockResolvedValue("https://fal.media/ref");
      submitToQueueMock
        .mockResolvedValueOnce({ kind: "queued", requestId: "one" })
        .mockResolvedValue({ kind: "queued", requestId: "two" });
      fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
      fetchQueueResultMock.mockResolvedValue({
        kind: "media",
        media: [{ url: "https://fal.media/clip.mp4" }],
      });
      downloadMediaMock.mockResolvedValue({ bytes: Buffer.from("still") });
      const made = generateShortVideoHeyGenClips(input);
      await vi.advanceTimersByTimeAsync(8_000);
      expect((await made).clips.size).toBe(0);
      expect(submitToQueueMock).toHaveBeenCalledTimes(2);
      expect(emitCoreWarningMock).toHaveBeenCalledWith(
        expect.objectContaining({ reason: "frozen_once" }),
        expect.anything(),
        undefined,
      );
      expect(emitCoreWarningMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          reason: "frozen",
          providerMessage: "picture still for 1.6s",
        }),
        expect.anything(),
        undefined,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("orders a refused clip once more, never an open job, and reports a clip shorter than its beat", async () => {
    vi.useFakeTimers();
    try {
      const input = {
        portraitPng: Buffer.from("portrait"),
        voiceoverMp3: Buffer.from("speech"),
        voiceoverDurationSec: 10,
        talkingWindows: [{ beatIndex: 0, startSec: 0, durationSec: 3 }],
        clipCache: new Map<string, HeyGenClip>(),
      };
      const make = async () => {
        const made = generateShortVideoHeyGenClips(input);
        await vi.advanceTimersByTimeAsync(4_000);
        return made;
      };
      runFfmpegMock.mockImplementation(async (args: string[]) => {
        writeFileSync(args.at(-1)!, "slice");
      });
      readFfmpegLogMock.mockResolvedValue(
        "  Duration: 00:00:02.00, start: 0.000000, bitrate: 99 kb/s",
      );
      uploadReferenceMock.mockResolvedValue("https://fal.media/ref");
      submitToQueueMock
        .mockResolvedValueOnce({ kind: "queued", requestId: "one" })
        .mockResolvedValue({ kind: "queued", requestId: "two" });
      fetchQueueStatusMock.mockResolvedValue({ kind: "not_found" });
      await make();
      expect(refuseHeyGenClips(input)).toEqual([]);
      fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
      fetchQueueResultMock.mockResolvedValue({
        kind: "media",
        media: [{ url: "https://fal.media/clip.mp4" }],
      });
      downloadMediaMock
        .mockResolvedValueOnce({ bytes: Buffer.from("bad") })
        .mockResolvedValue({ bytes: Buffer.from("good") });
      expect((await make()).clips.get(0)).toEqual(Buffer.from("bad"));
      expect(submitToQueueMock).toHaveBeenCalledTimes(1);
      expect(emitCoreWarningMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ askedSeconds: 3.45, clipSeconds: 2 }),
        expect.anything(),
      );
      expect(planHeyGenClips(input).holdUsd).toBe(0);

      expect(refuseHeyGenClips(input)).toMatchObject([{ seconds: 2 }]);
      expect(planHeyGenClips(input).holdUsd).toBeCloseTo(0.2);
      expect(await make()).toEqual({
        clips: new Map([[0, Buffer.from("good")]]),
        costUsd: 0.2,
      });
      expect((await make()).costUsd).toBe(0);
      expect(submitToQueueMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips invalid or oversized brand videos before hitting the 2-video cap", async () => {
    loadLiveResourcesMock.mockResolvedValue([
      {
        id: "f-oversized",
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        mimeType: "video/mp4",
        sourceId: "videos/huge.mp4",
      },
      {
        id: "f-not-video",
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        mimeType: "image/png",
        sourceId: "images/a.png",
      },
      {
        id: "f-good-1",
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        mimeType: "video/mp4",
        sourceId: "videos/ok1.mp4",
      },
      {
        id: "f-good-2",
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        mimeType: "video/mp4",
        sourceId: "videos/ok2.mp4",
      },
      {
        id: "f-good-3",
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        mimeType: "video/mp4",
        sourceId: "videos/ok3.mp4",
      },
    ]);

    driveHeadMock.mockImplementation(async (sourceId: string) => {
      if (sourceId === "videos/huge.mp4") {
        return {
          size: 30 * 1024 * 1024,
          access: "public",
          url: "https://blob/huge.mp4",
        };
      }
      return { size: 1024, access: "public", url: `https://blob/${sourceId}` };
    });

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
      );

    try {
      const loaded = await loadHarnessBrandVideos({
        workspaceId: "ws-1",
        userId: "u-1",
        organizationId: "org-1",
        fileIds: [
          "f-oversized",
          "f-not-video",
          "f-good-1",
          "f-good-2",
          "f-good-3",
        ],
      });
      expect(Object.keys(loaded)).toEqual(["video-1.mp4", "video-2.mp4"]);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("returns cached brand music bed from Studio Blob without calling fal", async () => {
    const cachedWav = Buffer.from([82, 73, 70, 70, 1, 2, 3, 4]);
    readStoredAssetBytesMock.mockResolvedValue(cachedWav);

    const audio = await ensureBrandMusicBedForProject({
      projectId: "p-cached",
    });
    expect(audio?.equals(cachedWav)).toBe(true);
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("fails open to null when FAL_KEY is missing", async () => {
    readStoredAssetBytesMock.mockResolvedValue(null);
    envState.FAL_KEY = undefined;
    expect(
      await ensureBrandMusicBedForProject({ projectId: "p-no-fal" }),
    ).toBeNull();
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("builds a stable private Studio Blob path per project", () => {
    expect(brandMusicBedPath("proj-42")).toBe(
      "projects/proj-42/image-studio/brand-cast/music-v1.wav",
    );
  });

  it("fails open without calling fal when Studio Blob cache read throws a transient error", async () => {
    readStoredAssetBytesMock.mockRejectedValue(new Error("blob timeout"));
    const audio = await ensureBrandMusicBedForProject({
      projectId: "p-read-err",
    });
    expect(audio).toBeNull();
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("declines music that would exceed the video quote", async () => {
    readStoredAssetBytesMock.mockResolvedValue(null);
    const ledger = new CreativeBudgetLedger(0.05);
    const audio = await ensureBrandMusicBedForProject({
      projectId: "p-no-budget",
      ledger,
    });
    expect(audio).toBeNull();
    expect(ledger.charges()).toHaveLength(0);
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("buys no music bed when the job has too little time left to record its spend", async () => {
    readStoredAssetBytesMock.mockResolvedValue(null);
    const ledger = new CreativeBudgetLedger(1);
    const audio = await ensureBrandMusicBedForProject({
      projectId: "p-late",
      ledger,
      deadlineMs: Date.now() + 60_000,
    });
    expect(audio).toBeNull();
    expect(ledger.charges()).toHaveLength(0);
    expect(submitToQueueMock).not.toHaveBeenCalled();
  });

  it("generates Lyria2 music on cold cache, records cost, caches in Studio Blob, and deduplicates concurrent callers", async () => {
    vi.useFakeTimers();
    try {
      const wav = new Uint8Array([82, 73, 70, 70, 9, 8, 7, 6]);
      readStoredAssetBytesMock.mockResolvedValue(null);
      submitToQueueMock.mockResolvedValue({
        kind: "queued",
        requestId: "req-lyria-1",
      });
      fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
      fetchQueueResultMock.mockResolvedValue({
        kind: "media",
        media: [{ url: "https://fal.media/music.wav" }],
      });
      downloadMediaMock.mockResolvedValue({
        bytes: wav,
        contentType: "audio/wav",
      });

      const ledger = new CreativeBudgetLedger(0.25);
      const callerACtrl = new AbortController();
      const callerAPromise = ensureBrandMusicBedForProject({
        projectId: "p-cold-dedupe",
        signal: callerACtrl.signal,
        ledger,
      });
      const otherLedger = new CreativeBudgetLedger(0.25);
      const callerBPromise = ensureBrandMusicBedForProject({
        projectId: "p-cold-dedupe",
        ledger: otherLedger,
      });
      await vi.advanceTimersByTimeAsync(1);

      // Aborting caller A must not cancel caller B's shared generation task.
      callerACtrl.abort();
      await vi.advanceTimersByTimeAsync(4_000);

      const [resA, resB] = await Promise.all([callerAPromise, callerBPromise]);
      expect(resA).toBeNull();
      expect(resB?.equals(Buffer.from(wav))).toBe(true);
      expect(submitToQueueMock).toHaveBeenCalledTimes(1);
      expect(ledger.settledUsd()).toBe(0.1);
      expect(ledger.charges()).toHaveLength(1);
      expect(otherLedger.charges()).toHaveLength(0);
      expect(studioPutMock).toHaveBeenCalledWith(
        "projects/p-cold-dedupe/image-studio/brand-cast/music-v1.wav",
        Buffer.from(wav),
        expect.objectContaining({
          access: "private",
          contentType: "audio/wav",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("still records Lyria2 cost and returns downloaded bytes if Studio Blob cache write throws", async () => {
    vi.useFakeTimers();
    try {
      const wav = new Uint8Array([82, 73, 70, 70, 5, 5, 5, 5]);
      readStoredAssetBytesMock.mockResolvedValue(null);
      submitToQueueMock.mockResolvedValue({
        kind: "queued",
        requestId: "req-lyria-2",
      });
      fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
      fetchQueueResultMock.mockResolvedValue({
        kind: "media",
        media: [{ url: "https://fal.media/music2.wav" }],
      });
      downloadMediaMock.mockResolvedValue({
        bytes: wav,
        contentType: "audio/wav",
      });
      studioPutMock.mockRejectedValueOnce(new Error("blob put failed"));

      const ledger = new CreativeBudgetLedger(0.25);
      const promise = ensureBrandMusicBedForProject({
        projectId: "p-put-fail",
        ledger,
      });
      await vi.advanceTimersByTimeAsync(4_000);

      const res = await promise;
      expect(res?.equals(Buffer.from(wav))).toBe(true);
      expect(ledger.settledUsd()).toBe(0.1);
      expect(ledger.charges()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("brand-matched beds", () => {
    const brand = { voiceTone: "Calm, caring and reassuring" };
    const reference = {
      id: "reference-1",
      durationSec: 12,
      cutTimes: [4, 8],
      accents: [{ atSec: 8, cue: "Bass hit" }],
      soundCard: {
        summary: "A sparse intro, then a lift",
        genre: ["tropical house"],
        bpm: 96,
        sections: [
          { startSec: 0, endSec: 8, styles: ["soft"], text: "Muted plucks" },
          { startSec: 8, endSec: 12, styles: ["drop"], text: "A bright bass" },
        ],
      },
    };
    const stored = (files: Record<string, Buffer>) =>
      readStoredAssetBytesMock.mockImplementation(
        async (path: string) => files[path] ?? null,
      );
    const dir = "projects/p-brand/image-studio/brand-cast";

    it("buys an original for the reference once, keeping the cached recording separate from the edit and the brand rotation", async () => {
      vi.useFakeTimers();
      try {
        const wav = Buffer.from("test music");
        const ledger = new CreativeBudgetLedger(0.11);
        const input = { projectId: "p-brand", brand, reference, ledger };
        stored({});
        submitToQueueMock.mockResolvedValue({
          kind: "queued",
          requestId: "music",
        });
        fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
        fetchQueueResultMock.mockResolvedValue({
          kind: "media",
          media: [{ url: "https://fal.media/track.wav" }],
        });
        downloadMediaMock.mockResolvedValue({
          bytes: wav,
          contentType: "audio/wav",
        });
        runFfmpegMock.mockRejectedValueOnce(new Error("Cannot decode"));
        const promise = ensureBrandMusicBedForProject(input);
        await vi.advanceTimersByTimeAsync(4_000);
        expect(await promise).toEqual(wav);
        const prompt = submitToQueueMock.mock.calls[0]![0].input.prompt;
        expect(prompt).toContain("96 BPM");
        expect(prompt).toContain("original calm instrumental");
        expect(prompt).toContain("tropical house");
        expect(prompt).toContain("8.00-12.00s drop A bright bass");
        expect(prompt).not.toContain(reference.id);
        expect(uploadReferenceMock).not.toHaveBeenCalled();
        expect(studioPutMock).toHaveBeenCalledTimes(1);
        const cachePath = studioPutMock.mock.calls[0]![0];
        expect(cachePath.startsWith(`${dir}/music-ref-`)).toBe(true);
        expect(studioPutMock).toHaveBeenCalledWith(
          cachePath,
          wav,
          expect.objectContaining({ access: "private" }),
        );
        stored({ [cachePath]: wav });
        expect(
          await ensureBrandMusicBedForProject({
            ...input,
            deadlineMs: Date.now() + 1_000,
            reference: { ...reference, accents: [] },
          }),
        ).toEqual(wav);
        expect(runFfmpegMock).toHaveBeenCalledTimes(1);
        expect(
          await ensureBrandMusicBedForProject({
            ...input,
            reference: { ...reference, id: "reference-2" },
          }),
        ).toBeNull();
        expect(ledger.settledUsd()).toBe(0.1);
        expect(submitToQueueMock).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not buy or reuse a bed under a silent reference", async () => {
      stored({ [`${dir}/music-v1.wav`]: Buffer.from("old") });
      expect(
        await ensureBrandMusicBedForProject({
          projectId: "p-brand",
          brand,
          reference: {
            ...reference,
            accents: [],
            soundCard: {
              summary: "Silence",
              genre: [],
              bpm: 0,
              sections: [
                {
                  startSec: 0,
                  endSec: 12,
                  styles: ["silent"],
                  text: "No music",
                },
              ],
            },
          },
        }),
      ).toBeNull();
      expect(readStoredAssetBytesMock).not.toHaveBeenCalled();
      expect(submitToQueueMock).not.toHaveBeenCalled();
    });

    it("uses a cached alternative without spending extra when the reference track is unavailable", async () => {
      const old = Buffer.from("old");
      stored({ [`${dir}/music-v2-calm-2.wav`]: old });
      expect(
        await ensureBrandMusicBedForProject({
          projectId: "p-brand",
          brand,
          reference,
          deadlineMs: Date.now() + 5_000,
        }),
      ).toEqual(old);
      expect(submitToQueueMock).not.toHaveBeenCalled();
      expect(runFfmpegMock).not.toHaveBeenCalled();
    });

    it("uses the bed after the one the last Reel used", async () => {
      const bed = Buffer.from([82, 73, 70, 70, 2]);
      stored({
        [`${dir}/music-v2-last.json`]: Buffer.from(JSON.stringify({ slot: 1 })),
        [`${dir}/music-v2-calm-2.wav`]: bed,
      });
      const audio = await ensureBrandMusicBedForProject({
        projectId: "p-brand",
        brand,
      });
      expect(audio?.equals(bed)).toBe(true);
      expect(submitToQueueMock).not.toHaveBeenCalled();
      expect(studioPutMock).toHaveBeenCalledWith(
        `${dir}/music-v2-last.json`,
        Buffer.from(JSON.stringify({ slot: 2 })),
        expect.objectContaining({ access: "private" }),
      );
    });

    it("makes a missing bed in the brand's mood and stores it at its own path", async () => {
      vi.useFakeTimers();
      try {
        const wav = new Uint8Array([82, 73, 70, 70, 3]);
        stored({});
        submitToQueueMock.mockResolvedValue({
          kind: "queued",
          requestId: "req-bed",
        });
        fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
        fetchQueueResultMock.mockResolvedValue({
          kind: "media",
          media: [{ url: "https://fal.media/bed.wav" }],
        });
        downloadMediaMock.mockResolvedValue({
          bytes: wav,
          contentType: "audio/wav",
        });
        const ledger = new CreativeBudgetLedger(0.25);
        const promise = ensureBrandMusicBedForProject({
          projectId: "p-brand",
          brand,
          ledger,
        });
        await vi.advanceTimersByTimeAsync(4_000);
        expect((await promise)?.equals(Buffer.from(wav))).toBe(true);
        expect(submitToQueueMock).toHaveBeenCalledTimes(1);
        expect(submitToQueueMock.mock.calls[0]![0].input.prompt).toContain(
          "felt piano",
        );
        expect(ledger.settledUsd()).toBe(0.1);
        expect(studioPutMock).toHaveBeenCalledWith(
          `${dir}/music-v2-calm-0.wav`,
          Buffer.from(wav),
          expect.objectContaining({ access: "private" }),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it("falls back to an earlier bed, then the old shared one, when a bed cannot be made", async () => {
      const old = Buffer.from([82, 73, 70, 70, 1]);
      stored({ [`${dir}/music-v1.wav`]: old });
      const ledger = new CreativeBudgetLedger(0.05);
      const audio = await ensureBrandMusicBedForProject({
        projectId: "p-brand",
        brand,
        ledger,
      });
      expect(audio?.equals(old)).toBe(true);
      expect(submitToQueueMock).not.toHaveBeenCalled();
      expect(ledger.charges()).toHaveLength(0);

      const earlier = Buffer.from([82, 73, 70, 70, 4]);
      stored({
        [`${dir}/music-v1.wav`]: old,
        [`${dir}/music-v2-calm-3.wav`]: earlier,
      });
      expect(
        (
          await ensureBrandMusicBedForProject({
            projectId: "p-brand",
            brand,
            ledger,
          })
        )?.equals(earlier),
      ).toBe(true);
    });

    it("keeps the one fixed bed when the switch is off", async () => {
      envState.CMO_VIDEO_MUSIC = "off";
      const old = Buffer.from([82, 73, 70, 70, 1]);
      stored({ [`${dir}/music-v1.wav`]: old });
      const audio = await ensureBrandMusicBedForProject({
        projectId: "p-brand",
        brand,
      });
      expect(audio?.equals(old)).toBe(true);
      expect(studioPutMock).not.toHaveBeenCalled();
    });
  });
});
