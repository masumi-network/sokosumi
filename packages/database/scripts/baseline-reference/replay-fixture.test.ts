import { Client } from "pg";
import { expect, it, onTestFinished, vi } from "vitest";
import { ReplayFixture } from "./replay-fixture.js";

it("refuses a non-loopback maintenance server before connecting", async () => {
  const connect = vi
    .spyOn(Client.prototype, "connect")
    .mockImplementation(() => {
      throw new Error("connection attempted");
    });
  onTestFinished(() => connect.mockRestore());
  await expect(
    ReplayFixture.open("postgresql://u:p@db.example.invalid/postgres"),
  ).rejects.toThrow("expected a direct loopback postgres maintenance database");
  expect(connect).not.toHaveBeenCalled();
});
