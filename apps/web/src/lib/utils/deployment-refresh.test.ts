import { describe, expect, it } from "vitest";

import { isStaleDeploymentError } from "./deployment-refresh";

describe("isStaleDeploymentError", () => {
  it.each([
    "Minified React error #306; visit https://react.dev/errors/306?args[]=undefined&args[]= for the full message or use the non-minified dev environment for full errors and additional helpful warnings.",
    "Element type is invalid. Received a promise that resolves to: undefined. Lazy element type must resolve to a class or function.",
  ])("matches a lazy element that resolved to no component: %s", (message) => {
    expect(isStaleDeploymentError(message)).toBe(true);
  });

  it.each([
    "Minified React error #3060; visit https://react.dev/errors/3060",
    "Element type is invalid: expected a string (for built-in components) or a class/function (for composite components) but got: undefined.",
  ])("ignores other React errors: %s", (message) => {
    expect(isStaleDeploymentError(message)).toBe(false);
  });
});
