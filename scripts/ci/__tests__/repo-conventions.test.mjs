import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "vitest";

// Conventions that used to live only as prose in docs/agents and .cursor/rules.
// Each case names the rule it replaces; docs/agents/audit-2026-12.md lists them.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function tracked(...pathspecs) {
  return execFileSync("git", ["ls-files", "-z", "--", ...pathspecs], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
}

const read = (file) => readFileSync(join(ROOT, file), "utf8");
const readJson = (file) => JSON.parse(read(file));

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

function dependencies(manifest) {
  return DEPENDENCY_FIELDS.flatMap((field) =>
    Object.entries(manifest[field] ?? {}),
  );
}

// Exact semver, optionally with a prerelease tag. Ranges, tags and `*` fail.
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function rangedDependencies(file, manifest) {
  return dependencies(manifest)
    .filter(([, spec]) => spec !== "workspace:*" && !EXACT_VERSION.test(spec))
    .map(([name, spec]) => `${file} ${name}@${spec}`);
}

const CROSS_PACKAGE_REEXPORT =
  /export\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\})\s*from\s*["'](@sokosumi\/[\w-]+)/g;

function crossPackageReexports(file, text, ownName) {
  return [...text.matchAll(CROSS_PACKAGE_REEXPORT)]
    .filter((match) => match[1] !== ownName)
    .map((match) => {
      const line = text.slice(0, match.index).split("\n").length;
      return `${file}:${line} re-exports ${match[1]}`;
    });
}

// `as unknown as X` discards type checking. Existing uses are counted per file;
// a file may only go down. Lower or remove its entry when you delete one.
const DOUBLE_CAST_BASELINE = {
  "apps/cmo/src/components/share/shared-strategy-view.tsx": 1,
  "apps/core/src/lib/db/network-scope.ts": 1,
  "apps/core/src/lib/evals/ably-stand-in.ts": 1,
  "apps/core/src/lib/evals/outbound-guard.ts": 4,
  "apps/core/src/lib/files/search-session.ts": 1,
  "apps/core/src/lib/image-studio/blob-store.ts": 1,
  "apps/core/src/lib/image-studio/fal-client.ts": 1,
  "apps/core/src/lib/soko-bot/owner-schedule-taint.ts": 1,
  "apps/core/src/routes/v1/chats/rooms/[id]/stream/post.ts": 1,
  "apps/core/src/services/chat-room-coworker-dispatch.service.ts": 1,
  "apps/core/src/services/contact-bulk.service.ts": 1,
  "apps/core/src/services/image-studio-jobs.service.ts": 3,
  "apps/core/src/services/job-refund.ts": 1,
  "apps/core/src/services/project-seo-audit-recheck-run.ts": 1,
  "apps/core/src/services/soko-bot-runtime/cmo-read-calendar.ts": 2,
  "apps/core/src/services/soko-bot-runtime/cmo-strategy-step.ts": 2,
  "apps/core/src/services/soko-bot-runtime/execution.ts": 1,
  "apps/core/src/services/task-payment-claim.service.ts": 3,
  "apps/core/src/services/task-x402-payment.refund.ts": 1,
  "apps/core/src/test-fixtures/task-schedule.ts": 2,
  "apps/web/src/app/(app)/contacts/components/contacts-map.tsx": 2,
  "apps/web/src/app/(app)/documents/[id]/_lib/private-cached-document.ts": 1,
  "apps/web/src/app/(app)/personal-assistant/components/proactive-settings.client.tsx": 1,
  "apps/web/src/app/(app)/projects/components/image-studio/studio-fixtures.ts": 1,
  "apps/web/src/app/(app)/projects/components/image-studio/studio-lightbox.tsx": 1,
  "apps/web/src/app/(app)/projects/components/image-studio/use-studio-state.ts": 2,
  "apps/web/src/app/(auth)/components/form/form-fields.tsx": 1,
  "apps/web/src/app/api/export/docx/route.ts": 3,
  "apps/web/src/components/organizations/organization-information/form-fields.tsx": 1,
  "apps/web/src/components/organizations/organization-member-invite/form-fields.tsx": 1,
  "apps/web/src/lib/services/image-studio.service.ts": 1,
  "packages/utils/src/test-console.ts": 5,
};

const NOT_PRODUCT_SOURCE =
  /(?:\.test\.|\/__tests__\/|\/test\/|\/generated\/|\.d\.ts$)/;

function doubleCastCounts(files, readText) {
  const counts = {};
  for (const file of files) {
    const count = readText(file).split("as unknown as").length - 1;
    if (count > 0) counts[file] = count;
  }
  return counts;
}

describe("repo conventions", () => {
  test("registry dependencies are pinned to an exact version", () => {
    const found = tracked("package.json", "*/package.json").flatMap((file) =>
      rangedDependencies(file, readJson(file)),
    );
    assert.deepEqual(
      found,
      [],
      'Pin the version pnpm-lock.yaml resolves ("1.2.3", not "^1.2.3"); workspace packages use "workspace:*".',
    );
  });

  test("no package re-exports another @sokosumi package", () => {
    const found = [];
    for (const manifestFile of tracked(
      "apps/*/package.json",
      "packages/*/package.json",
    )) {
      const dir = dirname(manifestFile);
      const ownName = readJson(manifestFile).name;
      for (const file of tracked(`${dir}/src/*.ts`, `${dir}/src/*.tsx`)) {
        found.push(...crossPackageReexports(file, read(file), ownName));
      }
    }
    assert.deepEqual(
      found,
      [],
      "Import the symbol from the package that owns it at each call site (.cursor/rules/avoid-re-exports.mdc).",
    );
  });

  test("Web reaches data only through Core", () => {
    const banned = dependencies(readJson("apps/web/package.json"))
      .map(([name]) => name)
      .filter((name) =>
        /^(?:@sokosumi\/database|@prisma\/.+|prisma|pg|postgres)$/.test(name),
      );
    assert.deepEqual(
      banned,
      [],
      "Web uses the generated Core client; add a Core endpoint instead (docs/agents/architecture.md#database-access).",
    );
    assert.deepEqual(
      tracked("apps/web").filter((file) => file.includes("/__mocks__/")),
      [],
      "Web colocates vi.mock next to the test; it has no __mocks__ directory.",
    );
  });

  test("Biome is configured once at the root", () => {
    const nested = tracked("*biome.json", "*biome.jsonc").filter(
      (file) => file !== "biome.jsonc",
    );
    const wrong = nested.filter((file) => {
      if (file.startsWith("apps/apple/")) return true;
      const config = readJson(file);
      return config.extends !== "//" || config.root !== false;
    });
    assert.deepEqual(
      wrong,
      [],
      'A workspace biome.json sets "root": false and "extends": "//"; apps/apple has none.',
    );
    const workspaceBiome = tracked("*/package.json").filter((file) =>
      dependencies(readJson(file)).some(([name]) => name === "@biomejs/biome"),
    );
    assert.deepEqual(
      workspaceBiome,
      [],
      "@biomejs/biome is a root-only devDependency.",
    );
  });

  test("double casts do not spread", () => {
    const files = tracked(
      "apps/*/src/*.ts",
      "apps/*/src/*.tsx",
      "packages/*/src/*.ts",
      "packages/*/src/*.tsx",
    ).filter((file) => !NOT_PRODUCT_SOURCE.test(file));
    assert.deepEqual(
      doubleCastCounts(files, read),
      DOUBLE_CAST_BASELINE,
      "Use a typed API, a type guard or schema validation instead of `as unknown as`. When you remove one, lower DOUBLE_CAST_BASELINE.",
    );
  });
});
