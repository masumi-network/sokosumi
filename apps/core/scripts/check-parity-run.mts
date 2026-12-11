import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import listed from "../src/test/parity-baseline-files.json" with {
  type: "json",
};
import { parsePending } from "../src/test/split-layout-pending";

const core = fileURLToPath(new URL("..", import.meta.url));
const suites = Object.keys(listed);
for (const file of suites) {
  if (!statSync(join(core, file), { throwIfNoEntry: false })?.isFile())
    throw new Error(`Missing parity baseline file: ${file}`);
}
const pending = parsePending(
  readFileSync(join(core, "src/test/split-layout-pending.txt"), "utf8"),
);
const files = suites.filter(
  (file) => process.env.SPLIT_LAYOUT_RUN !== "must-pass" || !pending.has(file),
);
if (!files.length) throw new Error("No parity baseline files selected.");
const directory = mkdtempSync(join(tmpdir(), "parity-run-"));
try {
  const report = join(directory, "vitest.json");
  execFileSync(
    "pnpm",
    [
      "exec",
      "vitest",
      "run",
      ...files,
      "--passWithNoTests=false",
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${report}`,
    ],
    { cwd: core, stdio: "inherit" },
  );
  const { testResults } = JSON.parse(readFileSync(report, "utf8")) as {
    testResults: { name: string; assertionResults: { status: string }[] }[];
  };
  const ran = testResults
    .filter((result) =>
      result.assertionResults.some((test) => test.status === "passed"),
    )
    .map((result) => relative(core, result.name))
    .sort();
  if (JSON.stringify(ran) !== JSON.stringify(files.sort()))
    throw new Error(
      `Vitest ran ${ran.length} of ${files.length} listed parity files. Missing: ${files.filter((file) => !ran.includes(file))}. Unexpected: ${ran.filter((file) => !files.includes(file))}.`,
    );
  console.log(
    `Vitest ran all ${files.length} listed parity files for this layout.`,
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
