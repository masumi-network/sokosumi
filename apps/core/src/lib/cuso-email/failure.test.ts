import { describe, expect, it } from "vitest";

import { CusoEmailRetryLater, cusoEmailFailure } from "./failure";

function resendError(statusCode: number | null, name = "application_error") {
  return Object.assign(new Error("Resend said no"), { name, statusCode });
}

describe("Cuso email failures", () => {
  it.each([
    [resendError(429, "rate_limit_exceeded")],
    [resendError(500, "internal_server_error")],
    [resendError(503)],
    [resendError(null)],
    [resendError(409, "concurrent_idempotent_requests")],
    [new CusoEmailRetryLater("Redis did not answer")],
    [Object.assign(new Error("db"), { code: "P1001" })],
    [Object.assign(new Error("tx"), { code: "P2028" })],
    [
      Object.assign(new Error("aborted due to timeout"), {
        name: "TimeoutError",
      }),
    ],
  ])("retries %s", (error) => {
    expect(cusoEmailFailure(error)).toBe("retry");
  });

  it("treats a 404 as gone", () => {
    expect(cusoEmailFailure(resendError(404, "not_found"))).toBe("gone");
  });

  it.each([
    [resendError(401, "invalid_api_key")],
    [resendError(422, "validation_error")],
    [resendError(409, "invalid_idempotent_request")],
    [new TypeError("x is undefined")],
    [Object.assign(new Error("unique"), { code: "P2002" })],
  ])("gives up on %s", (error) => {
    expect(cusoEmailFailure(error)).toBe("give_up");
  });
});
