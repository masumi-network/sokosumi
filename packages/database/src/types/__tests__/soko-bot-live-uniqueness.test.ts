import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const schema = readFileSync(join(packageRoot, "prisma/schema.prisma"), "utf8");

function sokoBotModel(): string {
  const match = schema.match(/model SokoBot\s*\{([\s\S]*?)\n\}/);
  expect(match, "model SokoBot in schema.prisma").toBeTruthy();
  return match?.[1] ?? "";
}

describe("one live Soko Bot per user and workspace", () => {
  it("has no plain unique that a tombstone would occupy", () => {
    // A full unique on (userId, workspaceId) counts deleted rows, so an owner
    // whose Tasks keep their bot on record could never create a new one.
    expect(sokoBotModel()).not.toMatch(/@@unique\(\[userId, workspaceId\]\)/);
  });

  it("maps the entity to soko_bot, not orchestrator", () => {
    expect(sokoBotModel()).toMatch(/@@map\("soko_bot"\)/);
    expect(schema).toMatch(/@@map\("soko_bot_usage"\)/);
    expect(schema).toMatch(/@@map\("chat_room_soko_bot_member"\)/);
    expect(schema).not.toMatch(/@@map\("orchestrator"\)/);
  });

  it("enforces the rule with a partial unique index instead", () => {
    // The schema declares it too, so `prisma migrate dev` never drops it.
    expect(sokoBotModel()).toMatch(
      /@@unique\(\[userId, workspaceId\], map: "soko_bot_user_workspace_live_key", where: \{ deletedAt: null \}\)/,
    );
  });

  it("names the column the way Prisma will query it", () => {
    // `soko_bot` maps only its table name, so its columns stay camelCase.
    // Adding `deleted_at` instead made Prisma query a column that did not
    // exist and every Soko Bot read returned 500.
    expect(sokoBotModel()).toMatch(/deletedAt\s+DateTime\?/);
    expect(sokoBotModel()).not.toMatch(/deletedAt[^\n]*@map\(/);
  });
});
