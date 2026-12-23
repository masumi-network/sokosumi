import { describe, expect, it } from "vitest";

import {
  CUSO_EMAIL_ATTACHMENT_MAX_BYTES,
  CUSO_EMAIL_ATTACHMENT_MAX_COUNT,
  pickEmailAttachments,
} from "./attachments";

function attachment(
  overrides: Partial<Parameters<typeof pickEmailAttachments>[0][number]> = {},
) {
  return {
    id: "att-1",
    filename: "brief.pdf",
    size: 1_000,
    contentType: "application/pdf",
    inline: false,
    downloadUrl: "https://inbound.resend.example/att-1",
    ...overrides,
  };
}

describe("which email attachments reach Cuso", () => {
  it("keeps a document with the type it is stored as", () => {
    const { kept, leftOut } = pickEmailAttachments([attachment()]);

    expect(kept).toEqual([
      expect.objectContaining({
        id: "att-1",
        filename: "brief.pdf",
        contentType: "application/pdf",
      }),
    ]);
    expect(leftOut).toEqual([]);
  });

  it("drops inline images, such as a signature logo, without naming them", () => {
    const { kept, leftOut } = pickEmailAttachments([
      attachment({
        filename: "logo.png",
        contentType: "image/png",
        inline: true,
      }),
    ]);

    expect(kept).toEqual([]);
    expect(leftOut).toEqual([]);
  });

  it("keeps an image the sender attached", () => {
    const { kept } = pickEmailAttachments([
      attachment({ filename: "photo.png", contentType: "image/png" }),
    ]);

    expect(kept).toHaveLength(1);
  });

  it("leaves out executables and names them", () => {
    const { kept, leftOut } = pickEmailAttachments([
      attachment({
        filename: "setup.exe",
        contentType: "application/x-msdownload",
      }),
    ]);

    expect(kept).toEqual([]);
    expect(leftOut).toEqual(["setup.exe"]);
  });

  it.each(["setup.exe", "setup", "setup.exe.", null])(
    "does not take the sender's word that %s is a PDF",
    (filename) => {
      const { kept, leftOut } = pickEmailAttachments([
        attachment({ filename }),
      ]);

      expect(kept).toEqual([]);
      expect(leftOut).toEqual([filename ?? "a file (application/pdf)"]);
    },
  );

  it("takes the type from the file name, not from the sender", () => {
    const { kept } = pickEmailAttachments([
      attachment({ contentType: "video/mp4" }),
    ]);

    expect(kept[0]?.contentType).toBe("application/pdf");
  });

  it.each(["image/svg+xml", "application/octet-stream"])(
    "keeps an SVG sent as %s, as plain text",
    (contentType) => {
      const { kept } = pickEmailAttachments([
        attachment({ filename: "diagram.SVG", contentType }),
      ]);

      expect(kept[0]?.contentType).toBe("text/plain");
    },
  );

  it("stores active types as plain text", () => {
    const { kept } = pickEmailAttachments([
      attachment({ filename: "page.html", contentType: "text/html" }),
    ]);

    expect(kept[0]?.contentType).toBe("text/plain");
  });

  it("leaves out a file over the size cap", () => {
    const { kept, leftOut } = pickEmailAttachments([
      attachment({ size: CUSO_EMAIL_ATTACHMENT_MAX_BYTES + 1 }),
    ]);

    expect(kept).toEqual([]);
    expect(leftOut).toEqual(["brief.pdf"]);
  });

  it("keeps only the first files up to the count cap", () => {
    const files = Array.from(
      { length: CUSO_EMAIL_ATTACHMENT_MAX_COUNT + 1 },
      (_, index) =>
        attachment({ id: `att-${index}`, filename: `part-${index}.pdf` }),
    );

    const { kept, leftOut } = pickEmailAttachments(files);

    expect(kept).toHaveLength(CUSO_EMAIL_ATTACHMENT_MAX_COUNT);
    expect(leftOut).toEqual([`part-${CUSO_EMAIL_ATTACHMENT_MAX_COUNT}.pdf`]);
  });

  it("names a file with no name by its type", () => {
    const { leftOut } = pickEmailAttachments([
      attachment({ filename: null, contentType: "application/x-msdownload" }),
    ]);

    expect(leftOut).toEqual(["a file (application/x-msdownload)"]);
  });
});
