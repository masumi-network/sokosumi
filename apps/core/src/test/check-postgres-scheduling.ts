import { Client } from "pg";
import { expect } from "vitest";
import postgresScheduling from "./postgres-scheduling.json" with {
  type: "json",
};

export function checkPostgresScheduling(
  file: string,
): (() => void) | undefined {
  if (
    postgresScheduling.serial.includes(file) ||
    postgresScheduling.parallel.includes(file)
  ) {
    return;
  }

  // Watch transaction commands at the driver so service calls and raw pg
  // fixtures are checked as well as direct Prisma calls in the test file.
  const query = Client.prototype.query;
  let usesSerializable = false;
  Client.prototype.query = function (this: Client, ...args: unknown[]) {
    const [config] = args;
    const sql =
      typeof config === "string"
        ? config
        : (config as { text?: string } | undefined)?.text;
    if (
      typeof sql === "string" &&
      /^(?:BEGIN(?:\s+(?:WORK|TRANSACTION))?|(?:START|SET)\s+TRANSACTION)\s+ISOLATION\s+LEVEL\s+SERIALIZABLE\b/iu.test(
        sql.trimStart(),
      )
    ) {
      usesSerializable = true;
    }
    return Reflect.apply(query, this, args);
  };
  return () => {
    Client.prototype.query = query;
    expect(
      usesSerializable,
      `Unclassified Serializable PostgreSQL suite ${file}. Add it to the serial or parallel list in src/test/postgres-scheduling.json after reviewing its lock usage.`,
    ).toBe(false);
  };
}
