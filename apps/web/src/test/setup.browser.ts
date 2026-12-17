import { cleanup } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect } from "vitest";
import { commands } from "vitest/browser";
import "../app/globals.css";

declare module "vitest/browser" {
  interface BrowserCommands {
    blockExternalRequests(): Promise<void>;
    takeBlockedRequests(): Promise<string[]>;
  }
}

beforeAll(async () => {
  await commands.blockExternalRequests();
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(async () => {
  cleanup();
  expect(
    await commands.takeBlockedRequests(),
    "Unmocked external requests",
  ).toEqual([]);
});
