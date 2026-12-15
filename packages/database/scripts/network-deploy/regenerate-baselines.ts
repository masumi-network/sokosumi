import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  connect,
  ReplayFixture,
  run,
} from "../baseline-reference/replay-fixture.js";
import { generateBaselines } from "./baseline-generator.js";
import {
  baselineDirectory,
  git,
  inputIds,
  repositoryRoot,
  sourceInputs,
} from "./check-baseline-source.js";
import { replayHistoricalMigrations } from "./historical-replay.js";

class Refusal extends Error {}
class RestoreError extends Error {}

// A first run has no committed entry to move aside or put back.
const absent = (error: NodeJS.ErrnoException) => {
  if (error.code !== "ENOENT") throw error;
};

// This process runs these from the working tree; the rest come from the archive.
const loadedInputs = sourceInputs.filter((path) => /\.(ts|json)$/.test(path));

/** The committed name stays: it becomes a ledger row, and later migrations sort after it. */
async function baselineName(target: string) {
  const names = new Set<string>();
  for (const side of ["shared", "network"]) {
    const entries = await readdir(join(target, side, "migrations")).catch(
      () => [],
    );
    for (const name of entries)
      if (name !== "migration_lock.toml") names.add(name);
  }
  if (names.size > 1) throw new Refusal("expected one committed baseline name");
  return (
    [...names][0] ??
    `${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}_baseline`
  );
}

/** Extracts the generator inputs at `commit` into `work`, including the order for replaying the legacy history. */
export async function archiveSource(
  root: string,
  commit: string,
  work: string,
) {
  const source = join(work, "source");
  await mkdir(source);
  execFileSync(
    "git",
    ["archive", "-o", join(work, "source.tar"), commit, "--", ...sourceInputs],
    { cwd: root },
  );
  execFileSync("tar", ["-xf", join(work, "source.tar"), "-C", source]);
  const prisma = join(source, "packages/database/prisma");
  const historical = JSON.parse(
    await readFile(
      join(
        source,
        "packages/database/scripts/network-deploy/historical-order.json",
      ),
      "utf8",
    ),
  );
  return { source, prisma, historical };
}

export async function regenerateBaselines(
  ref: string,
  sourceUrl: string,
  root = repositoryRoot,
  log: (line: string) => void = console.info,
) {
  const commit = git(root, ["rev-parse", "--verify", `${ref}^{commit}`]);
  const inputs = inputIds(root, commit);
  for (const path of sourceInputs) {
    if (!inputs[path]) throw new Refusal(`missing at ${ref}: ${path}`);
    if (
      loadedInputs.includes(path) &&
      git(root, ["hash-object", "--", path]) !== inputs[path]
    )
      throw new Refusal(`differs from ${ref}, merge it first: ${path}`);
  }
  const target = join(root, baselineDirectory);
  const name = await baselineName(target);
  const work = await mkdtemp(join(root, "packages/database/.regenerate-"));
  let fixture: ReplayFixture | undefined;
  let keepWork = false;
  try {
    fixture = await ReplayFixture.open(sourceUrl);
    const { major, version } = (
      await fixture.admin.query(
        "SELECT current_setting('server_version_num')::int / 10000 AS major, current_setting('server_version') AS version",
      )
    ).rows[0];
    // Deparsed text differs between majors; production runs PostgreSQL 17.
    if (major !== 17)
      throw new Refusal(`PostgreSQL 17 required, the server is ${major}`);
    const { source, prisma, historical } = await archiveSource(
      root,
      commit,
      work,
    );
    const reference = await fixture.create();
    const out = join(work, "out");
    const db = await connect(reference);
    let legacyCount: number;
    try {
      legacyCount = await replayHistoricalMigrations(
        db,
        reference,
        join(prisma, "migrations"),
        historical,
        join(work, "stage"),
      );
      run(
        "bash",
        [
          join(source, "packages/database/scripts/split-network-layout.sh"),
          reference.href,
        ],
        reference,
      );

      await generateBaselines(
        db,
        out,
        name,
        pathToFileURL(join(prisma, "network-layout/network-trigger-bodies/")),
      );
    } finally {
      await db.end();
    }
    await writeFile(
      join(out, "source.json"),
      `${JSON.stringify({ commit, inputs, legacyCount, postgres: version }, null, 2)}\n`,
    );
    await mkdir(target, { recursive: true });
    const committed = join(work, "committed");
    await mkdir(committed);
    const entries = ["shared", "network", "source.json"];
    let movedAside = 0;
    try {
      for (const entry of entries) {
        await rename(join(target, entry), join(committed, entry)).catch(absent);
        movedAside++;
        await rename(join(out, entry), join(target, entry));
      }
    } catch (error) {
      // On a failed move, put every committed entry back before the work folder goes.
      for (const entry of entries.slice(0, movedAside)) {
        const dest = join(target, entry);
        try {
          await rm(dest, { recursive: true, force: true });
          await rename(join(committed, entry), dest).catch(absent);
        } catch {
          keepWork = true;
        }
      }
      if (keepWork) throw new RestoreError(`restore failed; saved in ${work}`);
      throw error;
    }
    log(
      `${legacyCount} legacy migrations became 2 histories named ${name} in ${baselineDirectory}`,
    );
  } finally {
    await rmdir(target).catch(() => {});
    if (!keepWork) await rm(work, { recursive: true, force: true });
    await fixture?.close();
  }
}

if (import.meta.main) {
  const url = process.env.NETWORK_BASELINE_SOURCE_URL;
  const [ref, ...rest] = process.argv.slice(2);
  if (!url || !ref || rest.length) {
    console.error(
      "usage: NETWORK_BASELINE_SOURCE_URL=<PostgreSQL 17 maintenance URL> regenerate-baselines.ts <ref>",
    );
    process.exitCode = 2;
  } else {
    // Database and child errors can carry the URL; print only our own refusals.
    await regenerateBaselines(ref, url).catch((error: unknown) => {
      console.error(
        error instanceof Refusal
          ? `regeneration refused: ${error.message}`
          : error instanceof RestoreError
            ? `regeneration failed: ${error.message}`
            : `regeneration failed: ${error instanceof Error ? error.name : "unknown"}`,
      );
      process.exitCode = 1;
    });
  }
}
