import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  requireStudioReferenceFiles,
  validateBrandImageBytes,
} from "./reference-files";

const { load, read, inRoom } = vi.hoisted(() => ({
  load: vi.fn(),
  read: vi.fn(),
  inRoom: vi.fn(),
}));
vi.mock("@/services/file-search.service", () => ({ loadLiveResources: load }));
vi.mock("@/lib/drive-blob", () => ({ driveRead: read, isInDataRoom: inRoom }));
const input = {
  workspaceId: "workspace",
  actor: { kind: "interactive" as const, userId: "u", organizationId: null },
  resourceIds: ["image"],
  brandImage: true,
};
const file = {
  id: "image",
  sourceId: "drive/users/u/image.png",
  sourceKind: "DRIVE_UPLOAD",
  mimeType: "image/png",
  sizeBytes: 18,
};
describe("brand image references", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    load.mockResolvedValue([file]);
  });
  it("uses the current actor and workspace to authorize the stored resource", async () => {
    await expect(requireStudioReferenceFiles(input)).resolves.toEqual([
      file.sourceId,
    ]);
    expect(load).toHaveBeenCalledWith(input, expect.anything());
    load.mockResolvedValue([]);
    await expect(requireStudioReferenceFiles(input)).rejects.toMatchObject({
      status: 404,
    });
  });
  it.each([
    { mimeType: "image/gif" },
    { sizeBytes: 0 },
    { sizeBytes: 12 * 1024 * 1024 + 1 },
  ])("rejects unsupported image metadata %o", async (change) => {
    load.mockResolvedValue([{ ...file, ...change }]);
    await expect(requireStudioReferenceFiles(input)).rejects.toMatchObject({
      status: 422,
    });
  });
  it("excludes data rooms even for a member who may read one", async () => {
    inRoom.mockResolvedValue(true);
    await expect(requireStudioReferenceFiles(input)).rejects.toMatchObject({
      status: 404,
    });
  });
  it.each([
    { bytes: [137, 80, 78, 71, 13, 10, 26, 10], valid: true },
    { bytes: [60, 115, 118, 103, 62], valid: false },
  ])(
    "checks the stored signature before attaching ($valid)",
    async ({ bytes, valid }) => {
      read.mockResolvedValue({
        stream: new Response(new Uint8Array(bytes)).body,
        size: bytes.length,
        access: "public",
        contentType: "image/png",
        contentRange: "bytes 0-11/16",
      });
      const result = validateBrandImageBytes(file.sourceId);
      if (valid) await expect(result).resolves.toBeUndefined();
      else await expect(result).rejects.toMatchObject({ status: 422 });
      expect(read).toHaveBeenCalledWith(
        file.sourceId,
        expect.objectContaining({ range: "bytes=0-11" }),
      );
    },
  );
});
