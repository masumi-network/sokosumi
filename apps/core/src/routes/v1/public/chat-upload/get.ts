import { createHash } from "node:crypto";

import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";

/**
 * The page a person opens from an MCP upload link (`chats_upload_url`
 * `pageUrl`). The Blob PUT URL rides in the fragment (base64url), which never
 * reaches a server; the page reads the allowed type and size from it, checks the
 * dropped file, and PUTs it to Blob. Blob refuses a second upload.
 */
const SCRIPT = `
const input = document.getElementById("file");
const hint = document.getElementById("hint");
const status = document.getElementById("status");
let target = null;
try { target = new URL(atob(location.hash.slice(1).replaceAll("-", "+").replaceAll("_", "/"))); } catch {}
const type = target?.searchParams.get("vercel-blob-allowed-content-types");
const max = Number(target?.searchParams.get("vercel-blob-maximum-size-in-bytes"));
const say = (text) => { status.textContent = text; };
if (!target || target.origin !== "https://vercel.com" || !target.pathname.startsWith("/api/blob") || !type || !max) {
  input.disabled = true;
  say("This upload link is not valid. Ask your assistant for a new one.");
} else {
  hint.textContent = "One " + type + " file, up to " + (max >= 1048576 ? (max / 1048576).toFixed(1) + " MB" : Math.ceil(max / 1024) + " KB") + ".";
  if (type !== "text/plain") input.accept = type;
}
// A drop anywhere but on the live input would open the file in place of this page.
for (const event of ["dragover", "drop"]) {
  document.addEventListener(event, (e) => { if (e.target !== input || input.disabled) e.preventDefault(); });
}
input.addEventListener("change", async () => {
  const file = input.files?.[0];
  if (!file) return;
  if (type !== "text/plain" && file.type && file.type !== type) return say("This link takes " + type + " only. Pick another file.");
  if (file.size > max) return say("This file is too large for this link. Pick a smaller one.");
  input.disabled = true;
  say("Uploading…");
  try {
    const res = await fetch(target, { method: "PUT", headers: { "x-content-type": type }, body: file });
    if (res.ok) return say("Uploaded. Go back to your chat and say it's done.");
    const message = (await res.json().catch(() => null))?.error?.message ?? String(res.status);
    if (res.status >= 500) {
      input.disabled = false;
      return say("Upload failed: " + message + ". Try again.");
    }
    say((message.includes("already exists") ? "This link was already used. " : "Upload failed: " + message + ". ") + "Ask your assistant for a new link.");
  } catch {
    input.disabled = false;
    say("Upload failed. Check your connection and try again.");
  }
});
`;

const SCRIPT_HASH = createHash("sha256").update(SCRIPT).digest("base64");

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Upload a file · Sokosumi</title>
<style>
/* The app's tokens, as packages/email/src/theme/palette.ts copies them. */
:root { color-scheme: light dark; --bg: #f5f5f5; --surface: #ffffff; --text: #171717; --muted: #525252; --border: #d4d4d4; --accent: #ff51ff; }
@media (prefers-color-scheme: dark) { :root { --bg: #0c0c0c; --surface: #171717; --text: #fafafa; --muted: #a3a3a3; --border: #404040; --accent: #d141d1; } }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; box-sizing: border-box; background: var(--bg); color: var(--text); font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
main { width: 100%; max-width: 420px; }
h1 { font-size: 20px; font-weight: 600; margin: 0 0 4px; }
p { margin: 0; color: var(--muted); }
label { position: relative; display: block; margin: 24px 0 16px; padding: 48px 16px; text-align: center; border: 1px dashed var(--border); border-radius: 16px; background: var(--surface); }
label:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
/* The whole box is the input, so a click or a drop anywhere on it picks the file. */
input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
input:disabled { cursor: default; }
#status { color: var(--text); min-height: 1.5em; }
</style>
</head>
<body>
<main>
<h1>Upload a file to Sokosumi</h1>
<p id="hint">Your assistant asked for one file.</p>
<label>Choose or drop a file<input id="file" type="file"></label>
<p id="status" role="status" aria-live="polite"></p>
</main>
<script>${SCRIPT}</script>
</body>
</html>`;

const route = createRoute({
  method: "get",
  path: "/",
  tags: ["Chat Rooms"],
  security: [],
  description:
    "The page behind a one-use chat upload link's `pageUrl`. Static: the upload URL rides in the fragment.",
  responses: {
    200: {
      description: "Upload page",
      content: { "text/html": { schema: z.string() } },
    },
  },
});

export default function mount(app: OpenAPIHono) {
  app.openapi(route, (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    c.header(
      "Content-Security-Policy",
      `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${SCRIPT_HASH}'; connect-src https://vercel.com; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
    );
    return c.html(HTML);
  });
}
