import { FileSourceKind } from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  driveHeadMock,
  driveReadUrlMock,
  loadLiveResourcesMock,
  submitToQueueMock,
  fetchQueueStatusMock,
  fetchQueueResultMock,
  uploadReferenceMock,
  downloadMediaMock,
  runFfmpegMock,
} = vi.hoisted(() => ({
  driveHeadMock: vi.fn(),
  driveReadUrlMock: vi.fn(),
  loadLiveResourcesMock: vi.fn(),
  submitToQueueMock: vi.fn(),
  fetchQueueStatusMock: vi.fn(),
  fetchQueueResultMock: vi.fn(),
  uploadReferenceMock: vi.fn(),
  downloadMediaMock: vi.fn(),
  runFfmpegMock: vi.fn(),
}));

vi.mock("@/lib/drive-blob", () => ({
  driveHead: driveHeadMock,
  driveReadUrl: driveReadUrlMock,
}));
vi.mock("@/lib/evlog", () => ({ emitCoreWarning: vi.fn() }));
vi.mock("@/services/file-search.service", () => ({
  loadLiveResources: loadLiveResourcesMock,
}));
vi.mock("@/lib/image-studio/fal-client", () => ({
  submitToQueue: submitToQueueMock,
  fetchQueueStatus: fetchQueueStatusMock,
  fetchQueueResult: fetchQueueResultMock,
  uploadReference: uploadReferenceMock,
  downloadMedia: downloadMediaMock,
}));
vi.mock("@/lib/ffmpeg", () => ({ runFfmpeg: runFfmpegMock }));

import { loadHarnessBrandVideos } from "./cmo-short-video-audio.service";

describe("cmo-short-video-audio.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
});
