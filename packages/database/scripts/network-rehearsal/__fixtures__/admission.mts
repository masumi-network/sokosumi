import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { Socket } from "node:net";

// Install both tripwires before loading *any* admission code, including its imports.
let touched = false;
function trip(): never {
  touched = true;
  throw new Error("placement tripwire fired");
}
Socket.prototype.connect = trip;
registerHooks({
  resolve(specifier, context, next) {
    const resolved = next(specifier, context);
    if (specifier === "@sokosumi/core" || resolved.url.includes("/apps/core/"))
      trip();
    return resolved;
  },
});
const { admitDestination } = await import("../destination.js");
const { RehearsalError } = await import("../catalog.js");
const names = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const input =
  "postgresql://owner:canary_secret@db.example/fixture?sslmode=require";
for (const overrides of [
  {
    DATABASE_SCHEMA_SHARED: "public",
    DATABASE_SCHEMA_MAINNET: "public",
    DATABASE_SCHEMA_PREPROD: "public",
  },
  { DATABASE_SCHEMA_SHARED: "" },
  { NETWORK_PREPROD_ENABLED: "invalid" },
  { DATABASE_SCHEMA_PREPROD: undefined },
  { DATABASE_SCHEMA_PREPROD: "mainnet", DATABASE_SCHEMA_MAINNET: "preprod" },
  { DATABASE_SCHEMA_MAINNET: "custom" },
  { DATABASE_SCHEMA_PREPROD: "prepord" },
  { DATABASE_SCHEMA_FOURTH: "other" },
]) {
  const env = {
    ...names,
    ...overrides,
    DATABASE_URL_UNPOOLED: input,
    PREPROD_RESET_URL: input,
    NETWORK_REHEARSAL_URL: input,
  };
  for (const op of ["deploy", "reset", "rehearsal"] as const) {
    assert.throws(
      () => admitDestination(op, "preprod", env, ["db.example"]),
      RehearsalError,
    );
  }
}
assert.equal(touched, false);
