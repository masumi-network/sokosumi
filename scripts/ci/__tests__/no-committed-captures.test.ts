import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

// Media that code, a test or a doc reads. Apple commits its own render PNGs.
const KEPT = [
  "apps/apple/",
  "apps/web/docs/images/studio-brand-prompt/",
  "apps/web/docs/images/studio-headline-brand-font/",
  "docs/screenshots/auth-turnstile.png",
  "docs/screenshots/studio-phase3-brief-layout/01-headline-and-logo-spatial-plan.jpg",
  "docs/screenshots/studio-phase3-brief-layout/02-vague-brief-and-brand-hygiene-live.jpg",
];

const CAPTURE =
  /(?:^|\/)(?:docs|[^/]*shots)\/.*\.(?:png|jpe?g|gif|webp|avif|mp4|webm|mov)$/i;

test("the repo has no committed PR screenshots", () => {
  const found = execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(
      (file) =>
        CAPTURE.test(file) && !KEPT.some((kept) => file.startsWith(kept)),
    );
  assert.deepEqual(
    found,
    [],
    "Do not commit PR screenshots (docs/agents/delivery.md). If code or a doc reads the file, add it to KEPT.",
  );
});
