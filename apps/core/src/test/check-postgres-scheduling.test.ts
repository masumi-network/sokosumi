import { Client } from "pg";
import { expect, it, vi } from "vitest";
import { checkPostgresScheduling } from "./check-postgres-scheduling";

it("fails an unclassified PostgreSQL fixture that uses Serializable isolation", () => {
  const query = vi.spyOn(Client.prototype, "query").mockImplementation(() => {
    throw new Error("fixture query");
  });
  const check = checkPostgresScheduling(
    "src/test/unclassified.postgres.test.ts",
  );
  expect(typeof check).toBe("function");

  const client = new Client();
  expect(() => client.query("BEGIN ISOLATION LEVEL SERIALIZABLE")).toThrow(
    "fixture query",
  );
  expect(check).toThrow(
    "Unclassified Serializable PostgreSQL suite src/test/unclassified.postgres.test.ts",
  );
  expect(Client.prototype.query).toBe(query);
});
