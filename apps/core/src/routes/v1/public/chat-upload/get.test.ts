import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import app from "./index";

describe("GET /public/chat-upload", () => {
  it("serves the upload page, allowed to PUT to Blob and nowhere else", async () => {
    const response = await app.request("/");

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toMatch(/^text\/html/);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");

    const html = await response.text();
    const script = html.slice(
      html.indexOf("<script>") + "<script>".length,
      html.indexOf("</script>"),
    );
    const hash = createHash("sha256").update(script).digest("base64");
    expect(response.headers.get("Content-Security-Policy")).toBe(
      `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; connect-src https://vercel.com; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
    );
    expect(html).toContain('<input id="file" type="file"');
    expect(script).toContain('if (type !== "text/plain") input.accept = type;');
    expect(script).toContain(
      'if (type !== "text/plain" && file.type && file.type !== type)',
    );
  });
});
