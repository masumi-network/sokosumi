import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

interface CommandResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

// Kills a hung child: Vitest cannot interrupt a blocked synchronous test. Below the
// 60 s limits of prisma-subsets.test.ts, its only caller, with room for earlier work.
const RUN_BIN_TIMEOUT_MS = 30_000;

export function runBin(
  bin: string,
  args: string[],
  cwd: string,
  envOverrides?: Record<string, string | undefined>,
): CommandResult {
  try {
    const stdout = execFileSync(bin, args, {
      cwd,
      encoding: "utf8",
      env: { ...process.env, ...envOverrides },
      stdio: ["pipe", "pipe", "pipe"],
      timeout: RUN_BIN_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    return { status: 0, signal: null, stdout, stderr: "" };
  } catch (error) {
    // A timeout is not a command result: fail the test with Node's ETIMEDOUT error.
    if ((error as NodeJS.ErrnoException).code === "ETIMEDOUT") throw error;
    const failed = error as {
      status?: number | null;
      signal?: NodeJS.Signals | null;
      stdout?: string;
      stderr?: string;
    };
    return {
      status: failed.status ?? 1,
      signal: failed.signal ?? null,
      stdout: failed.stdout ?? "",
      stderr: failed.stderr ?? "",
    };
  }
}

export function hashDirectory(rootDir: string): {
  files: Map<string, string>;
  treeDigest: string;
} {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else {
        const rel = path.relative(rootDir, fullPath).split(path.sep).join("/");
        const fileHash = createHash("sha256")
          .update(readFileSync(fullPath))
          .digest("hex");
        files.set(rel, fileHash);
      }
    }
  };
  walk(rootDir);

  const treeHash = createHash("sha256");
  for (const [rel, fileHash] of [...files.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    treeHash.update(`${rel}\0${fileHash}\n`);
  }
  return { files, treeDigest: treeHash.digest("hex") };
}

export function diffFileMaps(
  before: Map<string, string>,
  after: Map<string, string>,
): string[] {
  const keys = new Set([...before.keys(), ...after.keys()]);
  return [...keys]
    .filter((key) => before.get(key) !== after.get(key))
    .sort((a, b) => a.localeCompare(b));
}

export interface TscDiagnostic {
  file: string;
  line: number;
  code: string;
  message: string;
}

export function runTscCheck(
  scratchRoot: string,
  probeDir: string,
  files: Record<string, string>,
): { status: number | null; diagnostics: TscDiagnostic[]; raw: string } {
  rmSync(probeDir, { recursive: true, force: true });
  mkdirSync(probeDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(probeDir, name), content);
  }
  writeFileSync(
    path.join(probeDir, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2023",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          strictNullChecks: true,
          noEmit: true,
          skipLibCheck: true,
          noUnusedLocals: true,
          allowImportingTsExtensions: true,
          typeRoots: [path.join(scratchRoot, "node_modules/@types")],
        },
        include: ["./*.ts"],
      },
      null,
      2,
    ),
  );
  const res = runBin(
    path.join(scratchRoot, "node_modules/.bin/tsc"),
    ["--project", path.join(probeDir, "tsconfig.json"), "--pretty", "false"],
    probeDir,
  );
  const raw = `${res.stdout}\n${res.stderr}`.trim();
  const diagnostics: TscDiagnostic[] = [];
  for (const line of raw.split("\n")) {
    const match = /^(.+?)\((\d+),\d+\): error (TS\d+): (.+)$/.exec(line.trim());
    if (!match) continue;
    diagnostics.push({
      file: path.basename(match[1]),
      line: Number(match[2]),
      code: match[3],
      message: match[4],
    });
  }
  return { status: res.status, diagnostics, raw };
}
