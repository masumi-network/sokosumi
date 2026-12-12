// Cuts the traced corner pieces out of src/avatar/bases.ts. Run after every re-trace:
//   pnpm --filter @sokosumi/soko-bot avatar:strip-corners
// Running it on a clean file changes nothing.
import { readFileSync, writeFileSync } from "node:fs";
import { AVATAR_BASES } from "../src/avatar/bases.ts";
import { withoutCornerPieces } from "../src/avatar/corners.ts";

const file = new URL("../src/avatar/bases.ts", import.meta.url);
let text = readFileSync(file, "utf8");
let changed = 0;
for (const base of Object.values(AVATAR_BASES)) {
  for (const shape of base.shapes) {
    const next = withoutCornerPieces(shape, base.W);
    if (next === shape) continue;
    const literal = `'${shape}'`;
    if (text.split(literal).length !== 2) {
      throw new Error("A shape is not written once as a single-quoted string");
    }
    text = text.replace(literal, () => (next ? `'${next}'` : '""'));
    changed += 1;
  }
}
writeFileSync(file, text);
console.log(`${changed} shapes changed`);
