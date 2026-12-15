import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const schema = readFileSync(
  join(packageRoot, "prisma/notification.prisma"),
  "utf8",
);

describe("notification publish retry migration", () => {
  it("leaves existing notifications unqueued", () => {
    for (const field of [
      "publishId",
      "publishPush",
      "publishCreated",
      "publishQueuedAt",
      "publishNextAttemptAt",
    ]) {
      expect(schema).toMatch(
        new RegExp(`${field}\\s+(String|Boolean|DateTime)\\?`),
      );
    }
  });

  it("indexes only pending work without a blocking index build", () => {
    expect(schema).toContain(
      "@@index([publishNextAttemptAt], where: { publishNextAttemptAt: { not: null } })",
    );
  });
});
