import assert from "node:assert/strict";
import { test } from "vitest";
import { redactSensitive } from "../src/error-redaction.js";

test("bare provider keys, Sokosumi keys, JWTs and private keys are redacted with no known secret", () => {
  const jwt =
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXZhbHVl";
  const pem =
    "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----";
  const text = `key sk-proj-abcdefghijklmnopqrstuv, coworker_abcdefghijklmnop0123, ${jwt}\n${pem}\n17 times 3 is 51`;
  const redacted = String(redactSensitive(text));
  for (const secret of [
    "sk-proj-abcdefghijklmnopqrstuv",
    "coworker_abcdefghijklmnop0123",
    jwt,
    "MIIEvQIBADANBg",
  ]) {
    assert.ok(!redacted.includes(secret), secret);
  }
  assert.ok(redacted.endsWith("17 times 3 is 51"));
});
