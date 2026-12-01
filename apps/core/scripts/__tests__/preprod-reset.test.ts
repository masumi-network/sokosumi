import { $Enums } from "@sokosumi/database";
import {
  type Connect,
  runPreprodReset,
} from "@sokosumi/database/preprod-reset";
import { describe, expect, it } from "vitest";

import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
} from "../../src/helpers/preprod-control";
import { networkKey } from "../../src/lib/network";
import { preprodResetConfig } from "../preprod-reset.mjs";

const SPLIT = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const URL = "postgresql://fixture@127.0.0.1/fixture";

/** A `pg` double that fails the test when a connection is opened. */
const noConnection: Connect = () => {
  throw new Error("a connection was opened");
};

async function run(args: string[], url: string | undefined, env = SPLIT) {
  const lines: string[] = [];
  const code = await runPreprodReset(args, url, preprodResetConfig(env), {
    connect: noConnection,
    log: (line) => lines.push(line),
    error: (line) => lines.push(line),
  });
  return { code, lines };
}

describe("preprod-reset.mts", () => {
  it.each([
    ["an unknown word", ["run", "--allow-host", "127.0.0.1"], URL, /Usage/],
    ["no --allow-host", ["plan"], URL, /Usage/],
    [
      "no PREPROD_RESET_URL",
      ["plan", "--allow-host", "127.0.0.1"],
      undefined,
      /Set PREPROD_RESET_URL/,
    ],
  ])("refuses %s with exit 1 and one line", async (_label, args, url, line) => {
    const { code, lines } = await run(args, url);
    expect(code).toBe(1);
    expect(lines).toEqual([expect.stringMatching(line)]);
  });

  it("refuses today's layout, read as Core reads it, before connecting", async () => {
    const { code, lines } = await run(
      ["plan", "--allow-host", "127.0.0.1"],
      URL,
      {
        DATABASE_SCHEMA_SHARED: "",
        DATABASE_SCHEMA_MAINNET: "",
        DATABASE_SCHEMA_PREPROD: "",
      },
    );
    expect(code).toBe(1);
    expect(lines).toEqual([expect.stringMatching(/^Refused at row 2 /)]);
  });

  it("takes the schema names from Core's layout variables", () => {
    expect(preprodResetConfig(SPLIT).schemas).toEqual({
      shared: "shared",
      mainnet: "mainnet",
      preprod: "preprod",
    });
  });

  it("deletes by one prefix that leaves the pause and the generation", () => {
    const config = preprodResetConfig(SPLIT);
    expect(config.keyPrefix).toBe(networkKey("preprod", ""));
    expect(config.pauseKey).toBe(PREPROD_PAUSE_KEY);
    expect(config.generationKey).toBe(PREPROD_GENERATION_KEY);
    expect(config.pauseKey.startsWith(config.keyPrefix)).toBe(false);
    expect(config.generationKey.startsWith(config.keyPrefix)).toBe(false);
    expect(config.purchaseDiffKey.startsWith(config.keyPrefix)).toBe(true);
  });

  it("counts every turn status outside Core's settled list as live", () => {
    const { settledTurnStatuses } = preprodResetConfig(SPLIT);
    const statuses: string[] = Object.values($Enums.SokoBotTurnStatus);
    expect(
      settledTurnStatuses.every((status) => statuses.includes(status)),
    ).toBe(true);
    expect(
      statuses.filter((status) => !settledTurnStatuses.includes(status)),
    ).toEqual(
      expect.arrayContaining([
        "QUEUED",
        "STARTING",
        "RUNNING",
        "CANCEL_REQUESTED",
      ]),
    );
  });
});
