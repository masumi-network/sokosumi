import { Client } from "pg";
import { expect, it, vi } from "vitest";
import { refuseLegacyDeployOnPlacedDatabase } from "./legacy.js";

function clientWithQuery(run: () => Promise<unknown>): Pick<Client, "query"> {
  const db = new Client();
  vi.spyOn(db, "query").mockImplementation((() => run()) as never);
  return db;
}

it("returns when the catalog check reports false", async () => {
  const db = clientWithQuery(async () => ({ rows: [{ placed: false }] }));
  await expect(refuseLegacyDeployOnPlacedDatabase(db)).resolves.toBeUndefined();
});

it("propagates a query error", async () => {
  const failure = new Error("connection closed");
  const db = clientWithQuery(async () => {
    throw failure;
  });
  await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toBe(failure);
});

it.each([
  ["empty rows", { rows: [] }],
  ["extra rows", { rows: [{ placed: false }, { placed: false }] }],
  ["missing rows", {}],
  ["undefined result", undefined],
  ["null placed", { rows: [{ placed: null }] }],
  ["string false", { rows: [{ placed: "false" }] }],
  ["numeric zero", { rows: [{ placed: 0 }] }],
  ["missing column", { rows: [{}] }],
  ["true placed", { rows: [{ placed: true }] }],
])("refuses when the catalog check returns %s", async (_label, response) => {
  const db = clientWithQuery(async () => response);
  await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toThrow(
    /^legacy deploy refused: placed database$/,
  );
});
