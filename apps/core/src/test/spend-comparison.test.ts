import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  baseFile,
  type Statement,
  withGrantMadeWithWorkspace,
} from "./spend-comparison";

const COLUMNS =
  '"id","createdAt","updatedAt","vendorId","workspaceId","permission","status","resolvedAt","resolvedById"';
const PLACEHOLDERS =
  '$1,$2,$3,$4,$5,CAST($6::text AS "public"."VendorPermission"),CAST($7::text AS "public"."VendorGrantStatus"),$8,$9';
const RETURNING = ["id", "createdAt", "updatedAt", "vendorId", "workspaceId"]
  .map((column) => `"public"."vendor_grant"."${column}"`)
  .concat([
    '"public"."vendor_grant"."permission"::text',
    '"public"."vendor_grant"."status"::text',
    '"public"."vendor_grant"."resolvedAt"',
    '"public"."vendor_grant"."resolvedById"',
    '"public"."vendor_grant"."requestedByUserId"',
  ])
  .join(", ");
const BINDS = [
  "<id 3>",
  "<time>",
  "<time>",
  "<id 2>",
  "<id 1>",
  "workspace",
  "GRANTED",
  "<time>",
  null,
];

/** The insert `origin/main` recorded: no `grantedOnWorkspaceCreate`. */
const recordedInsert: Statement = {
  sql: `INSERT INTO "public"."vendor_grant" (${COLUMNS}) VALUES (${PLACEHOLDERS}) RETURNING ${RETURNING}`,
  values: BINDS,
};
/** The insert Core sends now. */
const insertNow: Statement = {
  sql: `INSERT INTO "public"."vendor_grant" (${COLUMNS},"grantedOnWorkspaceCreate") VALUES (${PLACEHOLDERS},$10) RETURNING ${RETURNING}, "public"."vendor_grant"."grantedOnWorkspaceCreate"`,
  values: [...BINDS, true],
};
const other: Statement = { sql: "SELECT 1", values: [] };

function compareWith(observedInsert: Statement) {
  const dir = mkdtempSync(join(tmpdir(), "spend-comparison-"));
  try {
    const path = join(dir, "base.json");
    writeFileSync(
      path,
      JSON.stringify({
        case: { statements: { transactions: [[other, recordedInsert]] } },
      }),
    );
    baseFile(path, false, { debitMoved: false }).expectAsOnBase(
      "case",
      { statements: { transactions: [[other, observedInsert]] } },
      undefined,
      withGrantMadeWithWorkspace,
    );
  } finally {
    rmSync(dir, { recursive: true });
  }
}

afterEach(() => vi.unstubAllEnvs());

describe("withGrantMadeWithWorkspace in exact mode", () => {
  beforeEach(() => {
    vi.stubEnv("PARITY_SQL", "1");
  });
  it("turns the recorded grant insert into the one Core sends now", () => {
    expect(withGrantMadeWithWorkspace([[other, recordedInsert]])).toEqual([
      [other, insertNow],
    ]);
  });

  it("refuses a recorded grant insert of any other shape", () => {
    expect(() => withGrantMadeWithWorkspace([[insertNow]])).toThrow(
      /vendor_grant/,
    );
  });

  it("passes the grant insert Core sends now, compared as sent", () => {
    expect(() => compareWith(insertNow)).not.toThrow();
  });

  it("fails the old insert without the column", () => {
    expect(() => compareWith(recordedInsert)).toThrow();
  });

  it("fails the flag sent as false", () => {
    expect(() =>
      compareWith({ ...insertNow, values: [...BINDS, false] }),
    ).toThrow();
  });

  it("fails the flag missing from RETURNING", () => {
    expect(() =>
      compareWith({
        ...insertNow,
        sql: insertNow.sql.replace(
          ', "public"."vendor_grant"."grantedOnWorkspaceCreate"',
          "",
        ),
      }),
    ).toThrow();
  });
});

it("records a new payer case without applying a historical rewrite", () => {
  const directory = mkdtempSync(join(tmpdir(), "payer-new-case-"));
  try {
    const path = join(directory, "base.json");
    writeFileSync(path, "{}\n");
    vi.stubEnv("CI", undefined);
    vi.stubEnv(
      "PARITY_RECORD_RUN",
      `${process.pid}:${relative(fileURLToPath(new URL("../..", import.meta.url)), expect.getState().testPath!)}`,
    );
    vi.stubEnv("RECORD_BASE", "1");
    const observed = { statements: { transactions: [] }, rows: [1] };
    const rewrite = vi.fn(() => {
      throw new Error("historical only");
    });
    baseFile(path, true).expectAsOnBase("new payer", observed, rewrite);
    expect(rewrite).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      __recordedOnHead: true,
      "new payer": observed,
    });
  } finally {
    rmSync(directory, { recursive: true });
  }
});
