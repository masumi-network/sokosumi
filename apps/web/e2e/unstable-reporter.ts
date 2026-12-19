import { appendFileSync } from "node:fs";
import { relative } from "node:path";

import type { Reporter, Suite } from "@playwright/test/reporter";

/**
 * Lists flaky and failed tests in the GitHub job summary and sets the step
 * output `unstable`, so the workflow uploads the report of a green run too.
 */
export default class UnstableReporter implements Reporter {
  private suite?: Suite;

  onBegin(_config: unknown, suite: Suite) {
    this.suite = suite;
  }

  onEnd() {
    const lines = (this.suite?.allTests() ?? []).flatMap((test) => {
      const outcome = test.outcome();
      if (outcome !== "flaky" && outcome !== "unexpected") return [];
      const label = outcome === "flaky" ? "flaky" : "failed";
      const file = relative(process.cwd(), test.location.file);
      return [
        `- **${label}** [${test.parent.project()?.name}] ${file}:${test.location.line} ${test.title}`,
      ];
    });
    if (lines.length === 0) return;
    const { GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
    if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, "unstable=true\n");
    if (GITHUB_STEP_SUMMARY) {
      appendFileSync(
        GITHUB_STEP_SUMMARY,
        `### Unstable journeys\n\n${lines.join("\n")}\n`,
      );
    }
  }
}
