import assert from "node:assert/strict";
import { test } from "vitest";

import { createApiError } from "../../src/api/http-client.js";
import {
  buildJsonError,
  CliError,
  classifyError,
  EXIT_CODES,
} from "../../src/cli/errors.js";

test("CliError carries its code through classifyError", () => {
  const auth = classifyError(new CliError("AUTH_REQUIRED", "login first"));
  assert.equal(auth.code, "AUTH_REQUIRED");
  assert.equal(auth.exitCode, EXIT_CODES.AUTH_REQUIRED);

  const validation = classifyError(new CliError("VALIDATION", "bad flag"));
  assert.equal(validation.code, "VALIDATION");
  assert.equal(validation.exitCode, EXIT_CODES.VALIDATION);
});

test("API errors classify by HTTP status", () => {
  const cases: [number, string, number][] = [
    [401, "AUTH_REQUIRED", EXIT_CODES.AUTH_REQUIRED],
    [403, "PERMISSION_DENIED", EXIT_CODES.PERMISSION_DENIED],
    [404, "NOT_FOUND", EXIT_CODES.NOT_FOUND],
    [400, "VALIDATION", EXIT_CODES.VALIDATION],
    [422, "VALIDATION", EXIT_CODES.VALIDATION],
    [500, "API_ERROR", EXIT_CODES.API_ERROR],
  ];
  for (const [status, code, exit] of cases) {
    const result = classifyError(createApiError(status, { detail: "x" }));
    assert.equal(result.code, code, `status ${status}`);
    assert.equal(result.exitCode, exit, `status ${status} exit`);
    assert.equal(result.status, status);
  }
});

test("network failures classify as NETWORK", () => {
  const error = new TypeError("fetch failed");
  Object.defineProperty(error, "cause", { value: { code: "ECONNREFUSED" } });
  const result = classifyError(error);
  assert.equal(result.code, "NETWORK");
  assert.equal(result.exitCode, EXIT_CODES.NETWORK);
});

test("unclassified errors fall back to UNKNOWN with exit 1", () => {
  const result = classifyError(new Error("something odd"));
  assert.equal(result.code, "UNKNOWN");
  assert.equal(result.exitCode, 1);
});

test("buildJsonError includes code, and status only for API errors", () => {
  const apiPayload = buildJsonError(
    "denied",
    createApiError(403, { detail: "nope" }),
  );
  assert.deepEqual(apiPayload, {
    error: "denied",
    code: "PERMISSION_DENIED",
    status: 403,
  });

  const localPayload = buildJsonError(
    "login first",
    new CliError("AUTH_REQUIRED", "login first"),
  );
  assert.deepEqual(localPayload, {
    error: "login first",
    code: "AUTH_REQUIRED",
  });
  assert.equal("status" in localPayload, false);
});

const NETWORK_KINDS = [
  ["preprod_off", 403, "PERMISSION_DENIED", 4, "Preprod is switched off"],
  [
    "preprod_access_required",
    403,
    "PERMISSION_DENIED",
    4,
    "You have no Preprod access in this workspace",
  ],
  [
    "api_key_network_mismatch",
    403,
    "PERMISSION_DENIED",
    4,
    "This API key is for mainnet, and X-Sokosumi-Network names preprod",
  ],
  [
    "network_unknown",
    400,
    "VALIDATION",
    2,
    "X-Sokosumi-Network must be one of mainnet, preprod",
  ],
  [
    "mainnet_only_feature",
    422,
    "VALIDATION",
    2,
    "This feature is available on Mainnet only.",
  ],
] as const;

for (const [kind, status, code, exitCode, message] of NETWORK_KINDS) {
  const body = { error: "Refused", message, kind };

  test(`a ${kind} refusal reads as Core's sentence and the variable, in text and JSON`, () => {
    const named = createApiError(status, body, [], "preprod");
    assert.equal(named.message, `${message}\nSOKOSUMI_NETWORK=preprod`);
    const unnamed = createApiError(status, body);
    assert.equal(unnamed.message, `${message}\nSOKOSUMI_NETWORK is not set.`);

    assert.deepEqual(classifyError(named), { code, exitCode, status });
    assert.deepEqual(buildJsonError(named.message, named), {
      error: `${message}\nSOKOSUMI_NETWORK=preprod`,
      code,
      status,
      kind,
    });
  });
}

test("a refusal without a kind or with another kind prints what it printed before", () => {
  const withoutKind = { error: "Forbidden", message: "No access" };
  const otherKind = { ...withoutKind, kind: "organization_not_found" };
  for (const body of [withoutKind, otherKind]) {
    for (const network of [undefined, "preprod"] as const) {
      const error = createApiError(403, body, [], network);
      assert.equal(
        error.message,
        `Core API request failed with status 403: ${JSON.stringify(body)}`,
      );
      assert.deepEqual(buildJsonError(error.message, error), {
        error: error.message,
        code: "PERMISSION_DENIED",
        status: 403,
      });
    }
  }
});

test("a network kind without a text message keeps the plain message", () => {
  const body = { error: "Refused", kind: "preprod_off" };
  const error = createApiError(403, body, [], "preprod");
  assert.equal(
    error.message,
    `Core API request failed with status 403: ${JSON.stringify(body)}`,
  );
});

test("a kind on a local error or on a non-API error adds no field", () => {
  assert.deepEqual(
    buildJsonError("login first", new CliError("AUTH_REQUIRED", "login first")),
    { error: "login first", code: "AUTH_REQUIRED" },
  );
  assert.deepEqual(buildJsonError("odd", new Error("odd")), {
    error: "odd",
    code: "UNKNOWN",
  });
});

// What `origin/main` prints for an error response with no body or a JSON
// `null` body: no Network reading may change it, set or not.
test("an error response with an empty or null body prints what it printed before", () => {
  for (const [body, text] of [
    [undefined, "no response body"],
    [null, "null"],
  ] as const) {
    for (const network of [undefined, "mainnet", "preprod"] as const) {
      const error = createApiError(403, body, [], network);
      assert.equal(
        error.message,
        `Core API request failed with status 403: ${text}`,
      );
      assert.deepEqual(classifyError(error), {
        code: "PERMISSION_DENIED",
        exitCode: 4,
        status: 403,
      });
      assert.deepEqual(buildJsonError(error.message, error), {
        error: error.message,
        code: "PERMISSION_DENIED",
        status: 403,
      });
    }
  }
});
