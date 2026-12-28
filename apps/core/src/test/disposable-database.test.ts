import { Client } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertDisposableBenchDatabase } from "./disposable-database";

describe("assertDisposableBenchDatabase", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("accepts a local *_bench database over TCP or a socket", () => {
    for (const url of [
      "postgresql://postgres@localhost:55432/sokosumi_bench",
      "postgresql://postgres@127.0.0.1/sokosumi_bench",
      "postgresql://postgres@[::1]/sokosumi_bench",
      "postgresql://postgres@/sokosumi_bench?host=/tmp",
    ])
      expect(() => assertDisposableBenchDatabase(url), url).not.toThrow();
  });

  it("refuses a remote host however the URL names it, without connecting", () => {
    const connect = vi.spyOn(Client.prototype, "connect");
    for (const url of [
      // pg takes the query's host over the URL's.
      "postgresql://postgres@localhost:5432/sokosumi_bench?host=db.example.com",
      "postgresql://postgres@db.example.com/sokosumi_bench",
      "postgresql://postgres@localhost,db.example.com/sokosumi_bench",
    ])
      expect(() => assertDisposableBenchDatabase(url), url).toThrow(
        "is not a local database",
      );
    vi.stubEnv("PGHOST", "db.example.com");
    expect(() =>
      assertDisposableBenchDatabase("postgresql:///sokosumi_bench"),
    ).toThrow("is not a local database");
    expect(connect).not.toHaveBeenCalled();
  });

  it("refuses a local database that is not named disposable", () => {
    for (const url of [
      "postgresql://postgres@localhost/sokosumi",
      "postgresql://postgres@localhost/sokosumi_bench_copy",
      "postgresql://postgres@localhost/x?dbname=prod",
      undefined,
      "",
    ])
      expect(() => assertDisposableBenchDatabase(url), String(url)).toThrow(
        "Seeding refused",
      );
  });
});
