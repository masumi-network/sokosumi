import { beforeEach, describe, expect, it, vi } from "vitest";

const upload = vi.hoisted(() => ({ uploadDriveFile: vi.fn() }));
vi.mock("@/lib/utils/drive-file-upload.client", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/utils/drive-file-upload.client")
  >()),
  ...upload,
}));

import { DriveFileUploadError } from "@/lib/utils/drive-file-upload.client";
import {
  CombineDocumentsError,
  combineDocuments,
  combinedMarkdown,
} from "./combine-documents";

describe("combinedMarkdown", () => {
  it("puts each source under its title and nests its headings one level down", () => {
    expect(
      combinedMarkdown([
        { name: "Monday.md", text: "# Plan\n\nShip it.\n" },
        { name: "notes.txt", text: "" },
      ]),
    ).toBe("# Monday\n\n## Plan\n\nShip it.\n\n# notes\n");
  });

  it("leaves code blocks and level-six headings as written", () => {
    expect(
      combinedMarkdown([
        {
          name: "a.md",
          text: "```sh\n# comment\n```\n~~~\n## also code\n~~~\n###### Deep",
        },
      ]),
    ).toBe(
      "# a\n\n```sh\n# comment\n```\n~~~\n## also code\n~~~\n###### Deep\n",
    );
  });
});

function textResponse(text: string, ok = true) {
  return { ok, text: async () => text } as Response;
}

describe("combineDocuments", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
  });

  const files = [
    { pathname: "drive/organizations/o1/Notes/Week/b.md", name: "b.md" },
    { pathname: "drive/organizations/o1/Notes/a.md", name: "a.md" },
  ];

  it("reads every source, then saves one Document next to the first", async () => {
    fetchMock
      .mockResolvedValueOnce(textResponse("B"))
      .mockResolvedValueOnce(textResponse("A"));
    upload.uploadDriveFile.mockResolvedValue({ resourceId: "doc-1" });

    await expect(
      combineDocuments({ files, name: " Report.md ", roomPaths: [] }),
    ).resolves.toBe("doc-1");

    expect(fetchMock).toHaveBeenCalledWith(
      `/api/drive/content?${new URLSearchParams({ pathname: files[0].pathname })}`,
    );
    const [file, options] = upload.uploadDriveFile.mock.calls[0];
    expect(file.name).toBe("Report.md");
    expect(file.type).toBe("text/markdown");
    expect(await file.text()).toBe("# b\n\nB\n\n# a\n\nA\n");
    expect(options).toEqual({
      scope: "org",
      organizationId: "o1",
      folder: "Notes/Week",
    });
  });

  it("saves nothing when a source cannot be read and names it", async () => {
    fetchMock
      .mockResolvedValueOnce(textResponse("B"))
      .mockResolvedValueOnce(textResponse("", false));

    await expect(
      combineDocuments({ files, name: "R", roomPaths: [] }),
    ).rejects.toEqual(new CombineDocumentsError("unreadable", "a.md"));
    expect(upload.uploadDriveFile).not.toHaveBeenCalled();
  });

  it("refuses to mix a data room's files with files outside it", async () => {
    await expect(
      combineDocuments({ files, name: "R", roomPaths: ["Notes/Week"] }),
    ).rejects.toEqual(new CombineDocumentsError("mixed_data_room", "a.md"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses sources that add up to more than the cap", async () => {
    fetchMock.mockResolvedValue(textResponse("x".repeat(3 * 1024 * 1024)));

    await expect(
      combineDocuments({ files, name: "R", roomPaths: [] }),
    ).rejects.toEqual(new CombineDocumentsError("too_large"));
    expect(upload.uploadDriveFile).not.toHaveBeenCalled();
  });

  it("says when the name is taken in that folder", async () => {
    fetchMock.mockResolvedValue(textResponse("x"));
    upload.uploadDriveFile.mockRejectedValue(
      new DriveFileUploadError("duplicate", "exists"),
    );

    await expect(
      combineDocuments({
        files: [
          { pathname: "drive/users/u1/a.md", name: "a.md" },
          { pathname: "drive/users/u1/b.md", name: "b.md" },
        ],
        name: "a",
        roomPaths: [],
      }),
    ).rejects.toEqual(new CombineDocumentsError("duplicate", "a.md"));
    expect(upload.uploadDriveFile.mock.calls[0][1]).toEqual({ scope: "me" });
  });
});
