import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseNameStatus,
  shadowSelection,
  workspaceDirs,
} from "./web-affected-tests.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" });
const fixtures = [
  ["9666", "72cb9fb4bb"],
  ["9680", "148b6f20e2"],
  ["9677", "91e90f7d5a"],
  ["9678", "cebd8ae93b"],
  ["9668", "1586bf4eee"],
];

// Mirror dorny's "every" and the single *js anchor in the checked-in filters.
function filters() {
  const text = readFileSync(
    path.join(root, ".github/js-paths-filter.yml"),
    "utf8",
  );
  const picomatch = createRequire(import.meta.resolve("vitest"))("picomatch");
  function patterns(name) {
    const block = text.match(
      new RegExp(`^${name}:(?: &js)?\\n((?:  - .*\\n)+)`, "m"),
    );
    if (!block) throw new Error(`Missing filter ${name}`);
    return block[1]
      .trimEnd()
      .split("\n")
      .flatMap((line) =>
        line === "  - *js"
          ? patterns("js")
          : [picomatch(JSON.parse(line.slice(4)), { dot: true })],
      );
  }
  return Object.fromEntries(
    ["shadow-full", "web", "core", "packages", "packages-database"].map(
      (name) => {
        const rules = patterns(name);
        return [name, (file) => rules.every((matches) => matches(file))];
      },
    ),
  );
}

export function inputGraph() {
  const { traceImports } = createRequire(import.meta.url)(
    "../../packages/database/scripts/client-candidate-inventory.ts",
  );
  const roots = git("ls-files", "-z", "apps/core/src/*.postgres.test.ts")
    .split("\0")
    .filter(Boolean);
  const graph = traceImports(root, roots, [
    {
      from: "apps/core/src/test/core-log.ts",
      expression: "import(ownCopy)",
      reason:
        "The adjacent typeof import traces @/lib/evlog without its query.",
    },
  ]);
  if (
    !roots.length ||
    graph.unresolved.length ||
    graph.computed.some((site) => !site.classification)
  )
    throw new Error("Incomplete PostgreSQL graph");
  const postgres = new Set(roots);
  for (const { to } of graph.edges) {
    postgres.add(to);
    if (to.startsWith("packages/"))
      postgres.add(to.split("/").slice(0, 2).join("/"));
  }
  const reach = (roots) => new Set([...roots, ...workspaceDirs(root, roots)]);
  const gates = filters();
  return {
    postgres,
    dirs: reach([
      "apps/web",
      "apps/cmo",
      "apps/cmo-website",
      "apps/cmo-cli",
      "packages/mcp-ui",
    ]),
    core: reach(["apps/core"]),
    full: gates["shadow-full"],
    gates,
  };
}

export function report(input, active) {
  try {
    const result = shadowSelection(input);
    if (!result.skip.length) return { ...result, additional: [] };
    const [web, core, packages, database] =
      active ??
      ["web", "core", "packages", "packages-database"].map((name) =>
        String(input.changes.some((change) => input.gates[name](change.path))),
      );
    const scheduled = {
      web,
      core,
      "core-postgres": core,
      packages: database === "true" ? database : packages,
    };
    return {
      ...result,
      additional: result.skip.filter((job) => scheduled[job] !== "false"),
    };
  } catch {
    return fallback;
  }
}
const fallback = {
  skip: [],
  additional: [],
  reason: "unreadable diff or input graph",
};
export function writeReport(result, summary) {
  if (summary) {
    try {
      appendFileSync(
        summary,
        `### Affected tests (shadow only)\n\nWould skip among scheduled jobs: ${result.additional.join(", ") || "none"}.\n\n${result.reason ?? "All inputs classified."}\n`,
      );
    } catch (error) {
      console.error(error.message);
    }
  }
  console.log("affected-tests-shadow", JSON.stringify(result));
}

function main(args) {
  const ci = args[0] === "--ci";
  try {
    const graph = inputGraph();
    const revisions = ci
      ? [["HEAD", "HEAD"]]
      : args.length
        ? args.map((ref) => [ref, ref])
        : fixtures;
    let classified = 0;
    for (const [label, head] of revisions) {
      const base = `${head}^1`;
      const changes = parseNameStatus(
        git(
          "diff",
          "--name-status",
          "-z",
          "-M",
          "--end-of-options",
          base,
          head,
          "--",
        ),
      );
      const result = report(
        {
          ...graph,
          changes,
          readManifest: (side) =>
            JSON.parse(
              git(
                "show",
                `${side === "base" ? base : head}:apps/cli/package.json`,
              ),
            ),
        },
        ci ? args.slice(1) : undefined,
      );
      if (ci) return writeReport(result, process.env.GITHUB_STEP_SUMMARY);
      if (!result.reason) classified++;
      console.log(label, JSON.stringify(result));
    }
    console.log(`Classified ${classified}/${revisions.length}`);
  } catch (error) {
    console.error(error.message);
    writeReport(fallback, ci ? process.env.GITHUB_STEP_SUMMARY : undefined);
    if (!ci) process.exitCode = 1;
  }
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main(process.argv.slice(2));
