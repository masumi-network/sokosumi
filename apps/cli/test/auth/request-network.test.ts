import assert from "node:assert/strict";
import { test } from "vitest";

import {
  MAINNET_API_URL,
  PREPROD_API_URL,
  resolveRequestNetwork,
} from "../../src/auth/config.js";
import { CliError, classifyError, EXIT_CODES } from "../../src/cli/errors.js";

const HOSTS = {
  mainnet: MAINNET_API_URL,
  preprod: PREPROD_API_URL,
  custom: "https://core.example.test",
} as const;

function refusal(value: string, host: keyof typeof HOSTS) {
  try {
    resolveRequestNetwork(value, HOSTS[host]);
  } catch (error) {
    return error;
  }
  return undefined;
}

// Row 1
test("an unset or empty SOKOSUMI_NETWORK names no Network on any host", () => {
  for (const host of Object.values(HOSTS)) {
    assert.equal(resolveRequestNetwork(undefined, host), undefined);
    assert.equal(resolveRequestNetwork("", host), undefined);
  }
});

// Row 2
test("preprod on the Mainnet or a custom host names Preprod", () => {
  assert.equal(resolveRequestNetwork("preprod", HOSTS.mainnet), "preprod");
  assert.equal(resolveRequestNetwork("preprod", HOSTS.custom), "preprod");
});

// Row 3
test("mainnet on the Mainnet or a custom host names Mainnet", () => {
  assert.equal(resolveRequestNetwork("mainnet", HOSTS.mainnet), "mainnet");
  assert.equal(resolveRequestNetwork("mainnet", HOSTS.custom), "mainnet");
});

// Row 4
test("preprod on the old Preprod host names nothing: the host is the Network", () => {
  assert.equal(resolveRequestNetwork("preprod", HOSTS.preprod), undefined);
});

// The old host is told by the parsed origin of the destination: scheme,
// lower-cased host, default port. Not by a label, not by the written string.
const OLD_HOST_SPELLINGS = [
  "https://api.preprod.sokosumi.com/",
  "https://api.preprod.sokosumi.com:443",
  "https://API.Preprod.Sokosumi.COM",
  "https://api.preprod.sokosumi.com:443/",
  " https://api.preprod.sokosumi.com ",
  "https://api.preprod.sokosumi.com/v1",
  "https://api.preprod.sokosumi.com?x=1",
];

test("every spelling of the old Preprod origin is the old Preprod host", () => {
  for (const spelling of OLD_HOST_SPELLINGS) {
    assert.equal(
      resolveRequestNetwork("preprod", spelling),
      undefined,
      spelling,
    );
    const error = (() => {
      try {
        return resolveRequestNetwork("mainnet", spelling);
      } catch (thrown) {
        return thrown;
      }
    })();
    assert.ok(error instanceof CliError, spelling);
    assert.equal(classifyError(error).exitCode, 2, spelling);
  }
});

test("another scheme, port or host is not the old Preprod host", () => {
  for (const other of [
    "http://api.preprod.sokosumi.com",
    "https://api.preprod.sokosumi.com:8443",
    "https://api.preprod.sokosumi.com.example.test",
    "https://preprod.sokosumi.com",
    "https://api.sokosumi.com:443",
  ]) {
    assert.equal(resolveRequestNetwork("preprod", other), "preprod", other);
    assert.equal(resolveRequestNetwork("mainnet", other), "mainnet", other);
  }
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
    for (const host of ["mainnet", "preprod", "custom"] as const) {
      const error = refusal(value, host);
      assert.ok(
        error instanceof CliError,
        `${JSON.stringify(value)} on ${host}`,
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
