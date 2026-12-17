import { appendFileSync } from "node:fs";
import { shadowDiff } from "./web-affected-tests.mjs";

// Squash commits on main. Replay requires history, unlike the CI merge diff.
const fixtures = {
  9666: "72cb9fb4bb",
  9680: "148b6f20e2",
  9677: "91e90f7d5a",
  9678: "cebd8ae93b",
  9668: "1586bf4eee",
};

const args = process.argv.slice(2);
if (args[0] === "--ci") {
  const [, full, web, core, packages, database] = args;
  const active = {
    web,
    core,
    "core-postgres": core,
    packages: database === "true" ? database : packages,
  };
  const result =
    full === "false"
      ? shadowDiff("HEAD^1", "HEAD")
      : { skip: [], reason: "shared or missing filter" };
  const additional = result.skip.filter((job) => active[job] === "true");
  console.log(
    "affected-tests-shadow",
    JSON.stringify({ ...result, additional }),
  );
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `### Affected tests (shadow only)\n\nWould skip among scheduled jobs: ${additional.join(", ") || "none"}.\n\n${result.reason ?? "All inputs classified."}\n`,
  );
} else {
  const revisions = args.length
    ? args.map((ref) => [ref, ref])
    : Object.entries(fixtures);
  for (const [label, ref] of revisions) {
    const result = shadowDiff(`${ref}^1`, ref);
    console.log(label, JSON.stringify(result));
    if (result.reason?.startsWith("unreadable")) process.exitCode = 1;
  }
}
