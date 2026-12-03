import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCACertificates } from "node:tls";
import { afterEach, expect, it, vi } from "vitest";
import { digest } from "./catalog.js";
import { admitDestination, rehearsalDestination } from "./destination.js";

const names = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const direct = "postgresql://ow%40ner:p%2Fass@EP-TEST.example.neon.tech/d%20b";
const env = { ...names, DATABASE_URL_UNPOOLED: direct };
const preview = {
  VERCEL: "1",
  VERCEL_ENV: "preview",
  DATABASE_URL: direct.replace("EP-TEST", "ep-test-pooler"),
};

const host = "ep-test.example.neon.tech";
// Mirrors childEnvironment/runDeployChild in 18-1a. Replace with the real import once #8967 is on main.
type DeployChildRole = "shared" | "mainnet" | "preprod";
type DeployChildDestination =
  | {
      transport: "tls";
      role: DeployChildRole;
      prismaUrl: string;
      channelBinding?: "require";
    }
  | { transport: "loopback"; role: DeployChildRole };

function deploy(target = direct, settings: NodeJS.ProcessEnv = {}) {
  return admitDestination("deploy", "shared", {
    ...names,
    DATABASE_URL_UNPOOLED: target,
    ...settings,
  });
}
afterEach(() => vi.unstubAllEnvs());

it("Names refuse before a socket or Core import", () => {
  const fixture = join(import.meta.dirname, "__fixtures__/admission.mts");
  const child = spawnSync(process.execPath, ["--import", "tsx", fixture], {
    encoding: "utf8",
    timeout: 5000,
  });
  expect(child.stderr).toBe("");
  expect(child.stdout).toBe("");
  expect(child.status).toBe(0);
});

it("One canonical direct destination feeds both drivers", () => {
  const target = direct + "?sslmode=require&channel_binding=require";
  const dest = deploy(target, {
    VERCEL_ENV: "preview",
    DATABASE_URL: target.replace("EP-TEST", "ep-test-pooler"),
  }) satisfies DeployChildDestination;
  expect(dest.channelBinding).toBe("require");
  if (dest.transport !== "tls") throw new Error("TLS required");
  expect(dest.pgConfig).toEqual({
    user: "ow@ner",
    password: "p/ass",
    database: "d b",
    host: "ep-test.example.neon.tech",
    port: 5432,
    enableChannelBinding: true,
    ssl: {
      ca: getCACertificates("bundled"),
      rejectUnauthorized: true,
      servername: "ep-test.example.neon.tech",
    },
  });
  expect(dest.prismaUrl).toBe(
    "postgresql://ow%40ner:p%2Fass@ep-test.example.neon.tech:5432/d%20b?sslmode=verify-full",
  );
  expect(deploy().pgConfig.enableChannelBinding).toBe(false);
  const explicit = direct
    .replace("postgresql:", "postgres:")
    .replace(".tech/", ".tech:5432/");
  expect(
    deploy(explicit + "?channel_binding=require&sslmode=verify-full"),
  ).toEqual(dest);
  for (const changed of [
    direct.replace("EP-TEST", "ep-other"),
    direct.replace(".tech/", ".tech:5433/"),
  ])
    expect(deploy(changed).endpointDigest).not.toBe(dest.endpointDigest);
});

it("retains the original rehearsal baseline identity", () => {
  const dest = rehearsalDestination(direct.replace("d%20b", "%64%20b"), [host]);
  expect(dest.databaseChecksum).toBe(
    digest(JSON.stringify(["EP-TEST.example.neon.tech", "5432", "/%64%20b"])),
  );
});

it.each([
  ["endpoint", direct.replace("EP-TEST", "ep-other")],
  ["database", direct.replace("d%20b", "other")],
  ["owner", direct.replace("ow%40ner", "other")],
  ["port", direct.replace(".tech/", ".tech:5433/")],
  ["pooler", preview.DATABASE_URL],
])("Preview refuses a different %s", (_label, target) => {
  expect(() => deploy(target, preview)).toThrow();
});

it("refuses plaintext or routing overrides on the Preview parity URL", () => {
  for (const query of [
    "sslmode=disable",
    "options=endpoint%3Dother",
    "host=elsewhere",
  ]) {
    const pooled = preview.DATABASE_URL + "?" + query;
    expect(() =>
      deploy(direct, { ...preview, DATABASE_URL: pooled }),
    ).toThrow();
  }
});

it.each([
  ["encoded hostname", direct.replace("EP-TEST", "%65p-test")],
  ["missing user", "postgresql://:fixture@db.example/db"],
  ["missing password", direct.replace(":p%2Fass", "")],
  ["empty password", direct.replace("p%2Fass", "")],
  ["unescaped authority delimiter", direct.replace("ow%40ner", "ow@ner")],
  ["missing db", "postgresql://owner:fixture@db.example/"],
  ["multiple path segments", direct + "/../other"],
  ["escaped slash in database", direct + "%2fother"],
  ["invalid encoding", direct + "%00"],
  ["C1 in user", direct.replace("ow%40ner", "ow%C2%80ner")],
  ["C1 in password", direct.replace("p%2Fass", "p%C2%9Fass")],
  ["C1 in database", direct + "\u0085"],
  ["ambiguous numeric address", "postgresql://owner:fixture@127.1/db"],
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
    "channel_binding=require&unknown=value",
    "channel_binding=require&channel_binding=require",
    "channel_binding=disable",
    "channel_binding=prefer",
    "sslmode=disable",
  ].map((query) => [query, direct + "?" + query]),
])("refuses %s without printing the input", (_label, target) => {
  expect(() => deploy(target)).toThrow(
    /^(Invalid PostgreSQL destination or URL option|Plaintext requires an approved loopback listener)\.$/,
  );
});

it.each([
  ["PGOPTIONS", "canary", "PostgreSQL"],
  ["PGDATABASE", "canary", "PostgreSQL"],
  ["NODE_EXTRA_CA_CERTS", "/fixture/roots", "TLS trust"],
  ["SSL_CERT_FILE", "/fixture/roots", "TLS trust"],
  ["SSL_CERT_DIR", "/fixture/roots", "TLS trust"],
  ["NODE_OPTIONS", "--use-openssl-ca", "TLS trust"],
  ["NODE_OPTIONS", "--trace-warnings --use-system-ca", "TLS trust"],
])("checks %s in the snapshot and process", (key, value, kind) => {
  const message = new Error(`Inherited ${kind} settings refused.`);
  expect(() => deploy(direct, { [key]: value })).toThrow(message);
  vi.stubEnv(key, value);
  expect(() => deploy()).toThrow(message);
});

it.each([
  "relative.pem",
  join(import.meta.dirname, "absent.pem"),
  import.meta.dirname,
  "",
])("requires an absolute CA file (%#)", (value) => {
  vi.stubEnv("NETWORK_DEPLOY_CA_FILE", value);
  expect(() => deploy()).toThrow(/^Invalid PostgreSQL CA file\.$/);
});

it("uses the deploy child's source for the CA file", () => {
  expect(() =>
    deploy(direct, { NETWORK_DEPLOY_CA_FILE: import.meta.filename }),
  ).toThrow(/^Invalid PostgreSQL CA file\.$/);
});

it("requires a single PEM certificate in the CA file", ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "placement-ca-"));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  const path = join(dir, "ca.pem");
  vi.stubEnv("NETWORK_DEPLOY_CA_FILE", path);
  const [first, second] = getCACertificates("bundled");
  for (const invalid of [
    "",
    "not a PEM",
    first + "\n" + second,
    "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----",
  ]) {
    writeFileSync(path, invalid);
    expect(() => deploy()).toThrow(/^Invalid PostgreSQL CA file\.$/);
  }
});

it.each([
  ["deploy", "DATABASE_URL_UNPOOLED"],
  ["reset", "PREPROD_RESET_URL"],
  ["rehearsal", "NETWORK_REHEARSAL_URL"],
] as const)("checks the %s role and direct host", (operation, key) => {
  const config = { ...names, [key]: direct };
  type Role = Parameters<typeof admitDestination>[1];
  for (const role of ["shared", "mainnet", "preprod", "unknown"] as const) {
    const admit = () =>
      admitDestination(operation, role as Role, config, [host]);
    if (role === "unknown" || (operation === "reset" && role !== "preprod"))
      expect(admit).toThrow(/^Unknown placement operation or schema role\.$/);
    else expect(admit().role).toBe(role);
  }
  for (const pooler of [
    "branch-pooler.example",
    "branch-pooler",
    "pooler.example",
    "pgbouncer.example",
  ]) {
    const target = { ...names, [key]: direct.replace(/EP-TEST[^/]+/, pooler) };
    expect(() =>
      admitDestination(operation, "preprod", target, [pooler]),
    ).toThrow(/^Direct PostgreSQL endpoint required\.$/);
  }
});

it("requires approval for plaintext deploy on loopback", () => {
  expect(() =>
    deploy("postgresql://owner:fixture@localhost/db?sslmode=disable"),
  ).toThrow(/^Plaintext requires an approved loopback listener\.$/);
});

it("uses TLS for a loopback rehearsal requesting channel binding without sslmode", () => {
  const target =
    "postgresql://owner:fixture@localhost/db?channel_binding=require";
  expect(
    admitDestination(
      "rehearsal",
      "preprod",
      { ...names, NETWORK_REHEARSAL_URL: target },
      ["localhost"],
    ),
  ).toMatchObject({
    transport: "tls",
    pgConfig: { enableChannelBinding: true },
  });
});

it("reset and rehearsal use only their own approved listener", () => {
  const plain = "postgresql://owner:fixture@127.0.0.1:23456/db?sslmode=disable";
  for (const [operation, key] of [
    ["reset", "PREPROD_RESET_URL"],
    ["rehearsal", "NETWORK_REHEARSAL_URL"],
  ] as const) {
    expect(() => admitDestination(operation, "preprod", env, [host])).toThrow();
    expect(() =>
      admitDestination(operation, "preprod", { ...env, [key]: direct }),
    ).toThrow(/^PostgreSQL listener is not approved\.$/);
    const local = { ...env, [key]: plain };
    const binding = { ...env, [key]: plain + "&channel_binding=require" };
    expect(() =>
      admitDestination(operation, "preprod", binding, ["127.0.0.1:23456"]),
    ).toThrow(/^Channel binding requires TLS\.$/);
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
  const settings = { ...names, VERCEL_ENV: "production", DATABASE_URL: direct };
  expect(() => admitDestination("deploy", "shared", settings)).toThrow();
});

it.each(["migrate deploy", "migrate resolve", "generate"])(
  "legacy Preview config still gates %s",
  (command) => {
    const args = command.split(" ");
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
