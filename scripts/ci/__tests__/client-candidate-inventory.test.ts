import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  assertNoCandidateImports,
  CANDIDATE_INVENTORY_ROOTS,
  inventoryCandidateImports,
} from "../../../packages/database/scripts/client-candidate-inventory.js";
import { fixtureGitEnv } from "./fixture-git-env.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const TURBO = path.join(ROOT, "node_modules/.bin/turbo");
const SCRIPT_TASKS = ["test:scripts", "test:scripts:quick"];
const turboEnv = () => ({
  ...Object.fromEntries(
    Object.entries(fixtureGitEnv()).filter(
      ([key]) => !key.startsWith("TURBO_"),
    ),
  ),
  TURBO_TELEMETRY_DISABLED: "1",
});

// A workspace with the repository's own task definitions, a generator held at a
// barrier before it publishes, and a scanner that records what it saw.
function scriptTaskFixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "sokosumi-script-order-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const { tasks } = JSON.parse(
    readFileSync(path.join(ROOT, "turbo.json"), "utf8"),
  );
  const { packageManager } = JSON.parse(
    readFileSync(path.join(ROOT, "package.json"), "utf8"),
  );
  const files: Record<string, string> = {
    "package.json": JSON.stringify({
      name: "fixture",
      private: true,
      packageManager,
      scripts: Object.fromEntries(
        SCRIPT_TASKS.map((task) => [task, "node scan.mjs"]),
      ),
    }),
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    ".gitignore":
      ".turbo-cache/\npackages/database/src/generated/\n*.log\nstate/\n",
    "turbo.json": JSON.stringify({
      tasks: Object.fromEntries(
        ["prisma:generate", ...SCRIPT_TASKS.map((task) => `//#${task}`)].map(
          (task) => [task, tasks[task]],
        ),
      ),
    }),
    "scan.mjs": `import { existsSync, writeFileSync } from "node:fs";
writeFileSync("state/scan.log", existsSync("packages/database/src/generated/done") ? "generated" : "missing", { flag: "a" });`,
    "packages/database/package.json": JSON.stringify({
      name: "@sokosumi/database",
      private: true,
      scripts: { "prisma:generate": "node gen.mjs" },
    }),
    "packages/database/gen.mjs": `import { existsSync, mkdirSync, writeFileSync } from "node:fs";
writeFileSync("../../state/started", "");
while (!existsSync("../../state/release")) await new Promise((done) => setTimeout(done, 10));
if (existsSync("../../state/fail")) process.exit(1);
mkdirSync("src/generated", { recursive: true });
writeFileSync("src/generated/done", "");`,
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  mkdirSync(path.join(dir, "state"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, env: fixtureGitEnv() });
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "fixture");
  return dir;
}

async function runHeld(dir: string, task: string) {
  for (const name of ["started", "release", "scan.log"])
    rmSync(path.join(dir, "state", name), { force: true });
  const child = spawn(
    TURBO,
    ["run", task, "--cache-dir=.turbo-cache", "--output-logs=errors-only"],
    { cwd: dir, env: turboEnv(), stdio: "ignore" },
  );
  const exit = new Promise<number | null>((done) =>
    child.on("close", (code) => done(code)),
  );
  // Barrier: release the generator only after it is running (or turbo restored its output).
  while (
    !existsSync(path.join(dir, "state/started")) &&
    child.exitCode === null
  )
    await new Promise((done) => setTimeout(done, 10));
  writeFileSync(path.join(dir, "state/release"), "");
  const code = await exit;
  const log = path.join(dir, "state/scan.log");
  return { code, scans: existsSync(log) ? readFileSync(log, "utf8") : "" };
}

it("orders both root script tests after client generation in the real task graph", () => {
  for (const task of SCRIPT_TASKS) {
    const plan = JSON.parse(
      execFileSync(TURBO, ["run", task, "--dry=json"], {
        cwd: ROOT,
        env: turboEnv(),
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
      }),
    );
    const root = plan.tasks.find(
      (entry: { taskId: string }) => entry.taskId === `//#${task}`,
    );
    expect(root.dependencies).toContain("@sokosumi/database#prisma:generate");
    expect(root.resolvedTaskDefinition.cache).toBe(false);
  }
});

it("runs the scan once, after cold or restored generation, and never after a failed one", async () => {
  const dir = scriptTaskFixture();
  for (const task of SCRIPT_TASKS) {
    expect(await runHeld(dir, task)).toEqual({ code: 0, scans: "generated" });
    rmSync(path.join(dir, "packages/database/src/generated"), {
      recursive: true,
    });
    // Cache hit: the generator does not run; turbo restores its outputs first.
    expect(await runHeld(dir, task)).toEqual({ code: 0, scans: "generated" });
    expect(
      existsSync(path.join(dir, "packages/database/src/generated/done")),
    ).toBe(true);
  }
  writeFileSync(
    path.join(dir, "packages/database/gen.mjs"),
    `${readFileSync(path.join(dir, "packages/database/gen.mjs"), "utf8")}\n`,
  );
  writeFileSync(path.join(dir, "state/fail"), "");
  for (const task of SCRIPT_TASKS) {
    const failed = await runHeld(dir, task);
    expect(failed.code).not.toBe(0);
    expect(failed.scans).toBe("");
  }
});

it("selects the uncached CI config tests for every candidate inventory root", () => {
  const { scripts } = JSON.parse(
    readFileSync(path.join(ROOT, "package.json"), "utf8"),
  );
  expect(scripts["ci:test"]).toBe("vitest run scripts/ci/");
  const filters = readFileSync(
    path.join(ROOT, ".github/js-paths-filter.yml"),
    "utf8",
  );
  const lines = filters.split("\nci-config:\n")[1].trim().split("\n");
  expect(lines).toHaveLength(1);
  const pattern: string = JSON.parse(lines[0].trim().slice(2));
  expect(pattern.startsWith("{") && pattern.endsWith("}")).toBe(true);
  const globs = pattern.slice(1, -1).split(",");
  for (const root of CANDIDATE_INVENTORY_ROOTS) {
    expect(globs).toContain(`${root}/**`);
  }
});

let cachedRepoInventory: ReturnType<typeof inventoryCandidateImports> | null =
  null;
const repoInventory = () => {
  cachedRepoInventory ??= inventoryCandidateImports(ROOT);
  return cachedRepoInventory;
};

// It resolves every production module: ~13s locally, 35-38s on CI runners.
it("production modules resolve without reaching restricted client candidates", () => {
  assertNoCandidateImports(repoInventory());
}, 120_000);

const DEPLOY_TOOLING_PREFIX = "packages/database/scripts/network-deploy/";

function findDeployToolingCrossings(
  inventory: Pick<
    ReturnType<typeof inventoryCandidateImports>,
    "roots" | "edges"
  >,
): string[] {
  const seeds = inventory.roots.filter(
    (file) => !file.startsWith(DEPLOY_TOOLING_PREFIX),
  );
  const adjacency = new Map<string, string[]>();
  for (const { from, to } of inventory.edges) {
    let targets = adjacency.get(from);
    if (!targets) {
      targets = [];
      adjacency.set(from, targets);
    }
    targets.push(to);
  }

  const reached = new Set<string>(seeds);
  const queue = [...seeds];
  for (let i = 0; i < queue.length; i++) {
    for (const next of adjacency.get(queue[i]) ?? []) {
      if (!reached.has(next)) {
        reached.add(next);
        queue.push(next);
      }
    }
  }

  return inventory.edges
    .filter(
      ({ from, to }) =>
        reached.has(from) &&
        !from.startsWith(DEPLOY_TOOLING_PREFIX) &&
        to.startsWith(DEPLOY_TOOLING_PREFIX),
    )
    .map(({ from, to }) => `${from} -> ${to}`)
    .sort();
}

function scriptMentionsDeployTooling(value: string): boolean {
  if (value.includes("network-deploy")) return true;
  return value
    .split(/\s+/)
    .filter(Boolean)
    .some((token) => path.posix.normalize(token).includes("network-deploy"));
}

function findDeployToolingScripts(root: string): {
  packageJsonCount: number;
  refs: string[];
} {
  const packageJsonFiles = execFileSync(
    "git",
    ["ls-files", "-z", "package.json", "**/package.json"],
    { cwd: root, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);

  const refs: string[] = [];
  for (const file of packageJsonFiles) {
    const pkg = JSON.parse(readFileSync(path.join(root, file), "utf8")) as {
      scripts?: Record<string, unknown>;
    };
    for (const [name, value] of Object.entries(pkg.scripts ?? {})) {
      if (typeof value === "string" && scriptMentionsDeployTooling(value))
        refs.push(`${file}#${name}`);
    }
  }
  return { packageJsonCount: packageJsonFiles.length, refs: refs.sort() };
}

function deployToolingFixture(files: Record<string, string>) {
  const dir = realpathSync(
    mkdtempSync(path.join(tmpdir(), "sokosumi-deploy-isolation-")),
  );
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const baseFiles: Record<string, string> = {
    "package.json": JSON.stringify({
      name: "fixture",
      private: true,
      scripts: { ok: "tsx packages/database/scripts/migrate-deploy.ts" },
    }),
    "packages/database/scripts/network-deploy/legacy.ts":
      "export function guard() {}\n",
    "packages/database/scripts/network-deploy/child.ts":
      'import "./legacy.js";\nexport {};\n',
    "packages/database/scripts/network-deploy/legacy.test.ts":
      'import "./legacy.js";\n',
    "packages/database/scripts/migrate-deploy.ts": "export {};\n",
    ...files,
  };
  for (const [name, content] of Object.entries(baseFiles)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  execFileSync("git", ["init", "-q"], { cwd: dir, env: fixtureGitEnv() });
  execFileSync("git", ["add", "."], { cwd: dir, env: fixtureGitEnv() });
  return dir;
}

// Every import crossing from live code into the deploy tooling, reviewed one
// by one, sorted. The importer -> target pairs and package scripts must equal these
// lists exactly, so an unlisted crossing and an entry nothing uses both fail.
const ALLOWED_DEPLOY_TOOLING_CROSSINGS: string[] = [
  "packages/database/scripts/baseline-reference/replay-fixture.ts -> packages/database/scripts/network-deploy/apply-baselines.ts",
];
const ALLOWED_DEPLOY_TOOLING_SCRIPTS: string[] = [
  "packages/database/package.json#prisma:apply-baselines",
  "packages/database/package.json#prisma:deploy:network",
];

it("pins deploy tooling imports and package scripts to their exact lists", () => {
  const inventory = inventoryCandidateImports(
    ROOT,
    execFileSync("git", ["ls-files", "-z"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    })
      .split("\0")
      .filter(Boolean),
  );
  const requiredEntrypoints = [
    "packages/database/scripts/migrate-deploy.ts",
    "packages/database/prisma.config.ts",
  ];
  for (const entry of requiredEntrypoints) {
    expect(inventory.roots).toContain(entry);
  }
  expect(inventory.roots.some((file) => file.startsWith("apps/"))).toBe(true);
  expect(findDeployToolingCrossings(inventory)).toEqual(
    ALLOWED_DEPLOY_TOOLING_CROSSINGS,
  );

  const { packageJsonCount, refs } = findDeployToolingScripts(ROOT);
  expect(packageJsonCount).toBeGreaterThan(0);
  expect(refs).toEqual(ALLOWED_DEPLOY_TOOLING_SCRIPTS);
}, 120_000);

it("flags imports, re-exports, literal dynamic imports, and package scripts targeting deploy tooling", () => {
  const cleanDir = deployToolingFixture({});
  expect(
    findDeployToolingCrossings(inventoryCandidateImports(cleanDir)),
  ).toEqual([]);
  expect(findDeployToolingScripts(cleanDir).refs).toEqual([]);

  for (const source of [
    'import "./network-deploy/legacy.js";\n',
    'export * from "./network-deploy/legacy.js";\n',
    'export async function load() { return import("./network-deploy/legacy.js"); }\n',
  ]) {
    const dir = deployToolingFixture({
      "packages/database/scripts/generate-client-candidates.ts": source,
    });
    expect(findDeployToolingCrossings(inventoryCandidateImports(dir))).toEqual([
      "packages/database/scripts/generate-client-candidates.ts -> packages/database/scripts/network-deploy/legacy.ts",
    ]);
  }

  const firstImporter = "packages/database/scripts/migrate-deploy.ts";
  const secondImporter = "apps/core/src/index.ts";
  const target = "packages/database/scripts/network-deploy/child.ts";
  for (const second of [false, true]) {
    const dir = deployToolingFixture({
      [firstImporter]: 'import "./network-deploy/child.js";\n',
      ...(second
        ? {
            [secondImporter]:
              'import "../../../packages/database/scripts/network-deploy/child.js";\n',
          }
        : {}),
    });
    expect(findDeployToolingCrossings(inventoryCandidateImports(dir))).toEqual(
      [
        `${firstImporter} -> ${target}`,
        ...(second ? [`${secondImporter} -> ${target}`] : []),
      ].sort(),
    );
  }

  const scriptDir = deployToolingFixture({
    "packages/database/package.json": JSON.stringify({
      name: "@sokosumi/database",
      private: true,
      scripts: {
        ok: "tsx scripts/migrate-deploy.ts",
        chdir: "cd scripts && tsx network-deploy/legacy.ts",
        normalized: "tsx scripts/./network-deploy/legacy.ts",
      },
    }),
  });
  expect(findDeployToolingScripts(scriptDir).refs).toEqual([
    "packages/database/package.json#chdir",
    "packages/database/package.json#normalized",
  ]);
});

function reviewedCopy(files: string[]) {
  const dir = realpathSync(
    mkdtempSync(path.join(tmpdir(), "sokosumi-computed-")),
  );
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of files) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(
      path.join(dir, file),
      readFileSync(path.join(ROOT, file), "utf8"),
    );
  }
  // The scan reads these files as text only; it never runs them.
  const unreviewed = (scanned = files) =>
    inventoryCandidateImports(dir, scanned)
      .computed.filter((site) => !site.classification)
      .map(({ from, expression }) => `${from}: ${expression}`);
  const edit = (file: string, change: (content: string) => string) =>
    writeFileSync(
      path.join(dir, file),
      change(readFileSync(path.join(dir, file), "utf8")),
    );
  return { dir, unreviewed, edit };
}

it("reviews each computed import expression, not the file around it", () => {
  const files = [
    "apps/core/vitest.config.ts",
    "scripts/agent-db/seed-auth-fixtures.mjs",
  ];
  for (const file of files) {
    const { dir, unreviewed, edit } = reviewedCopy([file]);
    const [site] = inventoryCandidateImports(dir, [file]).computed;
    expect(site.classification).toBeTruthy();
    // Unrelated edits and moved lines keep the review.
    edit(file, (content) => `// unrelated\nconst unrelated = 1;\n\n${content}`);
    expect(unreviewed()).toEqual([]);
    // A duplicate of an approved call does not inherit its approval.
    edit(file, (content) => `${content}\nvoid ${site.expression};\n`);
    expect(unreviewed()).toEqual([`${file}: ${site.expression}`]);
    // A changed argument and an added call each need review.
    const changed = site.expression.replace(/\)$/, ' + "")');
    edit(file, (content) =>
      content.replace(
        `void ${site.expression};`,
        `void ${changed};\nvoid import(String(unrelated));`,
      ),
    );
    expect(unreviewed()).toEqual([
      `${file}: ${changed}`,
      `${file}: import(String(unrelated))`,
    ]);
    // A new file with a computed import needs review.
    const added = "scripts/new-tool.mjs";
    mkdirSync(path.join(dir, "scripts"), { recursive: true });
    writeFileSync(path.join(dir, added), "await import(process.argv[2]);\n");
    edit(file, (content) =>
      content.replace(`void ${changed};\nvoid import(String(unrelated));`, ""),
    );
    expect(unreviewed([file, added])).toEqual([
      `${added}: import(process.argv[2])`,
    ]);
    expect(() =>
      assertNoCandidateImports(inventoryCandidateImports(dir, [added])),
    ).toThrow(`${added}: import(process.argv[2])`);
  }
});

it("discovers tracked production roots and fails on missing roots, bad configs and relevant unresolved edges", () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "sokosumi-roots-")));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const files: Record<string, string> = {
    "apps/x/src/a.ts": 'import "./styles.css";\nimport "./font.woff2";\n',
    "apps/x/src/a.test.ts": 'import "./missing.js";\n',
    "apps/x/src/types.d.ts": "export {};\n",
    "packages/y/__tests__/b.ts": 'import "./missing.js";\n',
    "packages/y/e2e/c.ts": 'import "./missing.js";\n',
    "scripts/c.mjs": "export {};\n",
    "other/d.ts": 'import "./missing.js";\n',
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), content);
  }
  execFileSync("git", ["init", "-q"], { cwd: dir, env: fixtureGitEnv() });
  execFileSync("git", ["add", "."], { cwd: dir, env: fixtureGitEnv() });
  const result = inventoryCandidateImports(dir);
  expect(result.roots).toEqual(["apps/x/src/a.ts", "scripts/c.mjs"]);
  expect(result.exclusions.sort()).toEqual([
    "apps/x/src/a.test.ts",
    "apps/x/src/types.d.ts",
    "packages/y/__tests__/b.ts",
    "packages/y/e2e/c.ts",
  ]);
  // Documented asset exceptions only: style and font imports.
  assertNoCandidateImports(result);
  expect(() => inventoryCandidateImports(dir, ["apps/x/src/gone.ts"])).toThrow(
    "Missing inventory root apps/x/src/gone.ts",
  );
  writeFileSync(path.join(dir, "scripts/c.mjs"), 'import "./missing.js";\n');
  expect(() =>
    assertNoCandidateImports(inventoryCandidateImports(dir)),
  ).toThrow("Unresolved candidate edges");
  writeFileSync(path.join(dir, "apps/x/tsconfig.json"), "{");
  expect(() => inventoryCandidateImports(dir)).toThrow("Unreadable config");
  writeFileSync(
    path.join(dir, "apps/x/tsconfig.json"),
    JSON.stringify({ compilerOptions: { module: "no-such-module" } }),
  );
  expect(() => inventoryCandidateImports(dir)).toThrow("Invalid config");
});
