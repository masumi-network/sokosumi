import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const schemaPath = join(packageRoot, "prisma/notification.prisma");

function notificationModel(): string {
  const schema = readFileSync(schemaPath, "utf8");
  const match = schema.match(/model Notification\s*\{([\s\S]*?)\n\}/);

  expect(match, "model Notification in notification.prisma").toBeTruthy();

  return match?.[1] ?? "";
}

describe("chat notification lookup by room", () => {
  /**
   * Editing or deleting a message has to find the copy of it that its
   * notifications carry, for every recipient at once. Without this index that
   * read is a sequential scan of every notification in the product.
   */
  it("notification.prisma indexes notifications by kind and referenceId", () => {
    expect(notificationModel()).toContain("@@index([kind, referenceId])");
  });
});
