import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { expect, expectTypeOf, it, vi } from "vitest";
import { admitDestination } from "./destination.js";

const names = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const direct = "postgresql://ow%40ner:p%2Fass@EP-TEST.example.neon.tech/d%20b";
const env = { ...names, DATABASE_URL_UNPOOLED: direct };
const preview = {
  ...env,
  VERCEL: "1",
  VERCEL_ENV: "preview",
  DATABASE_URL: direct.replace("EP-TEST", "ep-test-pooler"),
};

it("Names refuse before a socket or Core import", () => {
  const child = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      join(import.meta.dirname, "__fixtures__/admission.mts"),
    ],
    { encoding: "utf8" },
  );
  expect(child.stderr).toBe("");
  expect(child.stdout).toBe("");
  expect(child.status).toBe(0);
});

it("One canonical direct destination feeds both drivers", () => {
  const dest = admitDestination("deploy", "shared", {
    ...preview,
    DATABASE_URL_UNPOOLED: direct + "?sslmode=require",
  });
  expect(dest.transport).toBe("tls");
  if (dest.transport !== "tls") throw new Error("TLS required");
  expectTypeOf(dest).toMatchTypeOf<{
    prismaUrl: string;
    role: "shared" | "preprod" | "mainnet";
  }>();
  expect(dest.pgConfig).toEqual({
    user: "ow@ner",
    password: "p/ass",
    database: "d b",
    host: "ep-test.example.neon.tech",
    port: 5432,
    ssl: { rejectUnauthorized: true, servername: "ep-test.example.neon.tech" },
  });
  expect(dest.prismaUrl).toBe(
    "postgresql://ow%40ner:p%2Fass@ep-test.example.neon.tech:5432/d%20b?sslmode=verify-full",
  );
  expect(
    admitDestination("deploy", "shared", {
      ...env,
      DATABASE_URL_UNPOOLED:
        direct.replace(".tech/", ".tech:5432/") + "?sslmode=verify-full",
    }),
  ).toEqual(dest);
  for (const changed of [
    direct.replace("EP-TEST", "ep-other"),
    direct.replace(".tech/", ".tech:5433/"),
  ])
    expect(
      admitDestination("deploy", "shared", {
        ...env,
        DATABASE_URL_UNPOOLED: changed,
      }).endpointDigest,
    ).not.toBe(dest.endpointDigest);
});

it.each([
  ["endpoint", direct.replace("EP-TEST", "ep-other")],
  ["database", direct.replace("d%20b", "other")],
  ["owner", direct.replace("ow%40ner", "other")],
  ["port", direct.replace(".tech/", ".tech:5433/")],
  ["pooler", preview.DATABASE_URL],
])("Preview refuses a different %s", (_label, target) => {
  expect(() =>
    admitDestination("deploy", "mainnet", {
      ...preview,
      DATABASE_URL_UNPOOLED: target,
    }),
  ).toThrow();
});

it("refuses plaintext or routing overrides on the Preview parity URL", () => {
  for (const query of [
    "sslmode=disable",
    "options=endpoint%3Dother",
    "host=elsewhere",
  ]) {
    expect(() =>
      admitDestination("deploy", "mainnet", {
        ...preview,
        DATABASE_URL: preview.DATABASE_URL + "?" + query,
      }),
    ).toThrow();
  }
});

it.each([
  ["encoded hostname", direct.replace("EP-TEST", "%65p-test")],
  ["missing user", "postgresql://db.example/db"],
  ["missing db", "postgresql://owner@db.example/"],
  ["multiple path segments", direct + "/../other"],
  ["escaped slash in database", direct + "%2fother"],
  ["invalid encoding", direct + "%00"],
  ["ambiguous numeric address", "postgresql://owner@127.1/db"],
  ["fragment", direct + "#"],
  ["unsupported scheme", direct.replace("postgresql:", "http:")],
  ...[
    "host=elsewhere",
    "port=1",
    "options=-crole%3Dother",
    "schema=shared",
    "application_name=user",
    "sslmode=require&sslmode=require",
    "unknown=value",
    "sslmode=prefer",
    "sslmode=disable",
  ].map((query) => [query, direct + "?" + query]),
])("refuses %s without printing the input", (_label, target) => {
  expect(() =>
    admitDestination("deploy", "mainnet", {
      ...env,
      DATABASE_URL_UNPOOLED: target,
    }),
  ).toThrow(
    /^Invalid PostgreSQL destination or URL option\.|^Plaintext requires an approved loopback listener\./,
  );
});

it("checks inherited PostgreSQL settings even with a supplied env snapshot", () => {
  expect(() =>
    admitDestination("deploy", "shared", { ...env, PGOPTIONS: "canary" }),
  ).toThrow("Inherited PostgreSQL");
  vi.stubEnv("PGDATABASE", "canary");
  try {
    expect(() => admitDestination("deploy", "shared", env)).toThrow(
      "Inherited PostgreSQL",
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

it("reset and rehearsal use only their own approved listener", () => {
  const plain = "postgresql://owner@127.0.0.1:23456/db?sslmode=disable";
  for (const [operation, key] of [
    ["reset", "PREPROD_RESET_URL"],
    ["rehearsal", "NETWORK_REHEARSAL_URL"],
  ] as const) {
    expect(() =>
      admitDestination(operation, "preprod", env, [
        "ep-test.example.neon.tech",
      ]),
    ).toThrow();
    const local = { ...env, [key]: plain };
    for (const wrong of [undefined, [], ["127.0.0.1"], ["127.0.0.1:23455"]]) {
      expect(() =>
        admitDestination(operation, "preprod", local, wrong),
      ).toThrow();
    }
    const destination = admitDestination(operation, "preprod", local, [
      "127.0.0.1:23456",
    ]);
    expect(destination).toMatchObject({
      transport: "loopback",
      pgConfig: { ssl: false, port: 23456 },
    });
    expect(destination).not.toHaveProperty("prismaUrl");
  }
});

it("Missing DATABASE_URL_UNPOOLED refuses for split deploy", () => {
  expect(() =>
    admitDestination("deploy", "shared", {
      ...names,
      VERCEL: "1",
      VERCEL_ENV: "production",
      DATABASE_URL: direct,
    }),
  ).toThrow();
});

it.each([["migrate", "deploy"], ["migrate", "resolve"], ["generate"]])(
  "legacy Preview config still gates %s %s",
  (...args) => {
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        "await import('./prisma.config.ts')",
        "--",
        ...args,
      ],
      {
        cwd: join(import.meta.dirname, "../.."),
        encoding: "utf8",
        env: {
          ...process.env,
          ...preview,
          DATABASE_URL_UNPOOLED: direct.replace("EP-TEST", "ep-wrong"),
        },
      },
    );
    const mutating = args[0] === "migrate";
    expect(child.status).toBe(mutating ? 1 : 0);
    if (mutating) expect(child.stderr).toContain("same Neon endpoint");
    expect(child.stderr + child.stdout).not.toContain("p%2Fass");
  },
);
