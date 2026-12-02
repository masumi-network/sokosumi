import { afterEach, describe, expect, it, vi } from "vitest";

import { cliSelectsOptInDbFile, optInDbExclude } from "../../vitest.config";

const node = "/usr/bin/node";
const vitestBin = "/repo/apps/core/node_modules/vitest/vitest.mjs";

describe("opt-in db vitest collect", () => {
  it("leaves opt-in files out of a default run and keeps the admin router test", () => {
    expect(cliSelectsOptInDbFile([node, vitestBin, "run"])).toBe(false);
    expect(optInDbExclude).toContain("src/**/*.postgres.test.ts");
    expect(optInDbExclude.join("\n")).not.toContain(
      "admin.integration.test.ts",
    );
  });

  it("collects the postgres paths the CI step passes", () => {
    expect(
      cliSelectsOptInDbFile([
        node,
        vitestBin,
        "run",
        "src/routes/v1/projects/get.postgres.test.ts",
        "src/helpers/project-activity.postgres.test.ts",
        "src/helpers/calendar-erasure.postgres.test.ts",
      ]),
    ).toBe(true);
  });

  it("collects a file stem or a line filter, not a directory or the admin file", () => {
    expect(
      cliSelectsOptInDbFile([
        node,
        vitestBin,
        "run",
        "seat-assignment-concurrency",
      ]),
    ).toBe(true);
    expect(
      cliSelectsOptInDbFile([node, vitestBin, "run", "calendar-erasure"]),
    ).toBe(true);
    expect(
      cliSelectsOptInDbFile([
        node,
        vitestBin,
        "run",
        "src/helpers/calendar-erasure.postgres.test.ts:40",
      ]),
    ).toBe(true);
    expect(cliSelectsOptInDbFile([node, vitestBin, "run", "src/helpers"])).toBe(
      false,
    );
    expect(
      cliSelectsOptInDbFile([
        node,
        vitestBin,
        "run",
        "src/routes/v1/admin/admin.integration.test.ts",
      ]),
    ).toBe(false);
    expect(
      cliSelectsOptInDbFile([
        node,
        vitestBin,
        "run",
        "src/routes/v1/admin/admin.integration.test.ts:25",
      ]),
    ).toBe(false);
    expect(
      cliSelectsOptInDbFile([
        node,
        vitestBin,
        "run",
        "src/routes/v1/projects/get.test.ts",
      ]),
    ).toBe(false);
  });
});

const argv = process.argv;

afterEach(() => {
  process.argv = argv;
});

/** The `unit` project's configured test limit for this command line. */
async function unitTestTimeout(args: string[]): Promise<number | undefined> {
  process.argv = [node, vitestBin, "run", ...args];
  vi.resetModules();
  const { default: config } = await import("../../vitest.config");
  const unit = config.test?.projects?.find(
    (project) =>
      typeof project === "object" &&
      "test" in project &&
      project.test?.name === "unit",
  );
  if (typeof unit !== "object" || !("test" in unit)) {
    throw new Error("no unit project");
  }
  return unit.test?.testTimeout ?? config.test?.testTimeout;
}

describe("PostgreSQL run test limit", () => {
  it("gives the opt-in PostgreSQL run 50 s", async () => {
    // CI's PostgreSQL step, then a single opt-in file by its stem.
    expect(await unitTestTimeout([".postgres.test.ts"])).toBe(50_000);
    expect(await unitTestTimeout(["calendar-erasure"])).toBe(50_000);
  });

  it("keeps the unit run on Vitest's 5 s", async () => {
    // Unset means Vitest's default. Not this file's own limit: a mixed
    // PostgreSQL run collects it too and gives it 50 s.
    expect(await unitTestTimeout([])).toBeUndefined();
    expect(
      await unitTestTimeout(["src/routes/v1/projects/get.test.ts"]),
    ).toBeUndefined();
  });
});
