import { expect, it } from "vitest";
import { localAdmin } from "./local-migrate.js";

it("pins the local maintenance connection to loopback", () => {
  expect(localAdmin("postgresql://dev@localhost:5433/postgres").href).toBe(
    "postgresql://dev@127.0.0.1:5433/postgres",
  );
});

it("sets an explicit default port for both pg and Prisma", () => {
  expect(localAdmin("postgresql://dev@localhost/postgres").port).toBe("5432");
});

it.each([
  "postgresql://localhost:5432/postgres",
  undefined,
  "postgresql://dev@db.example.org/postgres",
  "postgresql://dev@localhost/app",
  "postgresql://dev@localhost/postgres?host=db.example.org",
  "postgresql://localhost@db.example.org/postgres",
])("refuses an unsafe or missing maintenance URL %s", (input) => {
  expect(() => localAdmin(input)).toThrow(/MIGRATION_DATABASE_URL/);
});
