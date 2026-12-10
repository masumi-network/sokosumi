import { describe, expect, it } from "vitest";

import {
  isActiveContentType,
  normalizeUserUploadContentType,
  resolveUserUploadContentType,
  USER_UPLOAD_ALLOWED_CONTENT_TYPES,
} from "./user-upload-content-type.js";

describe("normalizeUserUploadContentType", () => {
  it("maps image/jpg to image/jpeg", () => {
    expect(normalizeUserUploadContentType("image/jpg")).toBe("image/jpeg");
  });

  it("maps the audio names browsers report to the allowed ones", () => {
    expect(normalizeUserUploadContentType("audio/x-m4a")).toBe("audio/m4a");
    expect(normalizeUserUploadContentType("audio/x-wav")).toBe("audio/wav");
    expect(normalizeUserUploadContentType("audio/mp3")).toBe("audio/mpeg");
  });

  it("ignores prototype keys in alias lookup", () => {
    expect(normalizeUserUploadContentType("constructor")).toBe("constructor");
    expect(normalizeUserUploadContentType("toString")).toBe("tostring");
  });
});

describe("resolveUserUploadContentType", () => {
  it("accepts an allowed declared type", () => {
    expect(resolveUserUploadContentType("x.bin", "application/pdf")).toBe(
      "application/pdf",
    );
  });

  it("normalizes declared type", () => {
    expect(resolveUserUploadContentType("x", "Application/PDF")).toBe(
      "application/pdf",
    );
  });

  it("maps declared image/jpg to image/jpeg", () => {
    expect(resolveUserUploadContentType("photo.jpg", "image/jpg")).toBe(
      "image/jpeg",
    );
  });

  it("strips parameters from declared type", () => {
    expect(resolveUserUploadContentType("x", "text/plain; charset=utf-8")).toBe(
      "text/plain",
    );
  });

  it("infers from filename when declared type is empty", () => {
    expect(resolveUserUploadContentType("report.pdf", "")).toBe(
      "application/pdf",
    );
  });

  it("infers from filename when declared type is application/octet-stream", () => {
    expect(
      resolveUserUploadContentType("report.pdf", "application/octet-stream"),
    ).toBe("application/pdf");
  });

  it("returns null when declared type is generic and extension is unknown", () => {
    expect(
      resolveUserUploadContentType("data.bin", "application/octet-stream"),
    ).toBeNull();
  });

  it("returns null for an unsupported explicit type", () => {
    expect(
      resolveUserUploadContentType("x.exe", "application/x-msdownload"),
    ).toBeNull();
  });

  it.each([
    "file.constructor",
    "file.toString",
    "file.__proto__",
    "file.valueOf",
  ])("returns null for prototype-key extension %s", (filename) => {
    expect(resolveUserUploadContentType(filename, "")).toBeNull();
    expect(
      resolveUserUploadContentType(filename, "application/octet-stream"),
    ).toBeNull();
  });

  it.each([
    "text/html",
    "text/xml",
    "application/xml",
    "application/x-msdownload",
    "text/javascript",
    "text/x-unknown",
  ])(
    "does not infer image/svg+xml from unsupported declared type %s",
    (declared) => {
      expect(resolveUserUploadContentType("diagram.svg", declared)).toBeNull();
    },
  );

  it("still resolves image/svg+xml for explicit or empty/generic declared types", () => {
    expect(resolveUserUploadContentType("diagram.svg", "image/svg+xml")).toBe(
      "image/svg+xml",
    );
    expect(resolveUserUploadContentType("diagram.svg", "")).toBe(
      "image/svg+xml",
    );
    expect(
      resolveUserUploadContentType("diagram.svg", "application/octet-stream"),
    ).toBe("image/svg+xml");
  });
});

// Uploads sit on a public Blob URL that serves the stored type: a file stored
// as HTML, XML, JavaScript or CSS runs or renders for anyone opening the link.
describe("active content is stored as plain text", () => {
  const ACTIVE_NAMES = [
    "page.html",
    "PAGE.HTML",
    "page.htm",
    "page.xhtml",
    "feed.xml",
    "sheet.xsl",
    "app.js",
    "app.mjs",
    "app.cjs",
    "style.css",
    "photo.png.html",
    "folder/page.html",
  ];
  const DECLARED = [
    "",
    "application/octet-stream",
    "text/html",
    "text/html; charset=utf-8",
    "application/xhtml+xml",
    "text/xml",
    "application/xml",
    "text/javascript",
    "application/javascript",
    "text/css",
    "image/svg+xml",
    "image/png",
    "application/pdf",
    "text/plain",
  ];

  it.each(ACTIVE_NAMES)(
    "%s is text/plain whatever the client declares",
    (name) => {
      for (const declared of DECLARED) {
        expect(resolveUserUploadContentType(name, declared)).toBe("text/plain");
      }
    },
  );

  it("never resolves a declared active type other than an SVG image", () => {
    for (const name of [
      "notes.txt",
      "photo.png",
      "report.pdf",
      "data",
      "x.bin",
    ]) {
      for (const declared of DECLARED) {
        const resolved = resolveUserUploadContentType(name, declared);
        if (resolved === null || resolved === "image/svg+xml") continue;
        expect(isActiveContentType(resolved)).toBe(false);
      }
    }
    expect(resolveUserUploadContentType("data", "text/html")).toBeNull();
    expect(resolveUserUploadContentType("x.bin", "text/javascript")).toBeNull();
  });

  it("allows no active type on the list except SVG", () => {
    expect(
      USER_UPLOAD_ALLOWED_CONTENT_TYPES.filter(isActiveContentType),
    ).toEqual(["image/svg+xml"]);
  });

  it("names the types a browser runs or renders", () => {
    for (const type of [
      "text/html",
      "Text/HTML; charset=utf-8",
      "application/xhtml+xml",
      "image/svg+xml",
      "text/xml",
      "application/xml",
      "application/rss+xml",
      "text/javascript",
      "text/javascript1.5",
      "text/livescript",
      "text/vbscript",
      "application/javascript",
      "application/x-javascript",
      "application/ecmascript",
      "application/x-ecmascript",
      "text/css",
    ]) {
      expect(isActiveContentType(type)).toBe(true);
    }
    for (const type of ["text/plain", "application/json", "image/png", ""]) {
      expect(isActiveContentType(type)).toBe(false);
    }
  });
});

describe("source and text files", () => {
  it.each([
    ["main.ts", "video/mp2t"],
    ["view.tsx", ""],
    ["view.jsx", "text/jsx"],
    ["config.yaml", "application/x-yaml"],
    ["config.yml", ""],
    ["Cargo.toml", ""],
    ["server.log", ""],
    ["schema.sql", "application/sql"],
    ["script.py", "text/x-python"],
    ["main.go", ""],
    ["lib.rs", ""],
  ])("%s declared as %j is text/plain", (name, declared) => {
    expect(resolveUserUploadContentType(name, declared)).toBe("text/plain");
  });

  it("falls back to the extension for a declared type the list does not know", () => {
    expect(resolveUserUploadContentType("notes.md", "text/x-markdown")).toBe(
      "text/markdown",
    );
  });

  it.each([
    "setup.exe",
    "app.dmg",
    "tool.msi",
    "run.sh",
    "run.bat",
    "run.ps1",
    "app.apk",
  ])("still refuses %s", (name) => {
    expect(resolveUserUploadContentType(name, "")).toBeNull();
    expect(
      resolveUserUploadContentType(name, "application/octet-stream"),
    ).toBeNull();
  });
});
