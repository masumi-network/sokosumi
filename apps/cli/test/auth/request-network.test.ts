import assert from "node:assert/strict";
import { test } from "vitest";

import { resolveRequestNetwork } from "../../src/auth/config.js";
import { CliError, classifyError, EXIT_CODES } from "../../src/cli/errors.js";

function refusal(value: string, target: "mainnet" | "preprod" | "custom") {
  try {
    resolveRequestNetwork(value, target);
  } catch (error) {
    return error;
  }
  return undefined;
}

// Row 1
test("an unset or empty SOKOSUMI_NETWORK names no Network on any host", () => {
  for (const target of ["mainnet", "preprod", "custom"] as const) {
    assert.equal(resolveRequestNetwork(undefined, target), undefined);
    assert.equal(resolveRequestNetwork("", target), undefined);
  }
});

// Row 2
test("preprod on the Mainnet or a custom host names Preprod", () => {
  assert.equal(resolveRequestNetwork("preprod", "mainnet"), "preprod");
  assert.equal(resolveRequestNetwork("preprod", "custom"), "preprod");
});

// Row 3
test("mainnet on the Mainnet or a custom host names Mainnet", () => {
  assert.equal(resolveRequestNetwork("mainnet", "mainnet"), "mainnet");
  assert.equal(resolveRequestNetwork("mainnet", "custom"), "mainnet");
});

// Row 4
test("preprod on the old Preprod host names nothing: the host is the Network", () => {
  assert.equal(resolveRequestNetwork("preprod", "preprod"), undefined);
});

// Row 5
test("mainnet on the old Preprod host is refused with exit code 2", () => {
  const error = refusal("mainnet", "preprod");
  assert.ok(error instanceof CliError);
  assert.equal(
    error.message,
    "SOKOSUMI_NETWORK=mainnet contradicts the Preprod host. Remove --preprod or the variable.",
  );
  assert.equal(classifyError(error).code, "VALIDATION");
  assert.equal(classifyError(error).exitCode, EXIT_CODES.VALIDATION);
  assert.equal(classifyError(error).exitCode, 2);
});

// Row 6
test("any other value is refused with exit code 2 on every host, never read as Mainnet", () => {
  for (const value of [
    "Preprod",
    "PREPROD",
    "Mainnet",
    "testnet",
    " preprod",
    "preprod ",
    "mainnet\n",
    " ",
  ]) {
    for (const target of ["mainnet", "preprod", "custom"] as const) {
      const error = refusal(value, target);
      assert.ok(
        error instanceof CliError,
        `${JSON.stringify(value)} on ${target}`,
      );
      assert.equal(
        error.message,
        "SOKOSUMI_NETWORK must be mainnet or preprod.",
      );
      assert.equal(classifyError(error).exitCode, 2);
    }
  }
});

// Rows 7 and 8 name clients and requests, not values: the Coworker client is
// pinned in api/http-client.test.ts and in cli/network-header.test.ts, the
// OAuth requests in cli/network-header.test.ts.
