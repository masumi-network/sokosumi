import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const databaseUrl = process.env.NETWORK_REHEARSAL_TEST_DATABASE_URL;
const fixtures = join(import.meta.dirname, "__fixtures__");
// Measured 1.1 s locally. Allow 30 s for CI startup and independent Node trust stores.
const timeout = 30_000;

describe.skipIf(!databaseUrl)("node-pg placement destination", () => {
  let scratch: string, ca: string, port: number;
  let fixture: ReturnType<typeof spawn>;
  let closed: Promise<unknown>;
  beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), "placement-cert-"));
    ca = join(scratch, "ca.pem");
    const reservation = createServer().listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const address = reservation.address();
    if (!address || typeof address === "string")
      throw new Error("Missing test listener");
    port = address.port;
    await new Promise<void>((done) => reservation.close(() => done()));
    fixture = spawn(
      "bash",
      [join(fixtures, "destination-postgres.sh"), String(port)],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    closed = once(fixture, "close");
    const lines = createInterface({ input: fixture.stdout! });
    try {
      const cert = await lines[Symbol.asyncIterator]().next();
      if (cert.done) throw new Error("TLS fixture did not start");
      await writeFile(ca, Buffer.from(cert.value, "base64"), { mode: 0o600 });
    } finally {
      lines.close();
    }
  }, timeout);
  afterAll(async () => {
    fixture?.stdin?.end();
    try {
      if (closed) expect(await closed).toEqual([0, null]);
    } finally {
      if (scratch) await rm(scratch, { recursive: true });
    }
  }, timeout);

  const invalid = "Invalid PostgreSQL destination or URL option.";
  const untrusted = expect.stringMatching(
    /^operation failed \[(UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY)\]\.$/,
  );
  const mismatch = "operation failed [ERR_TLS_CERT_ALTNAME_INVALID].";
  it.each([
    ["trusted", "localhost", true, ":secret_canary", ""],
    ["untrusted", "localhost", false, ":secret_canary", untrusted],
    ["hostname", "127.0.0.1", true, ":secret_canary", mismatch],
    ["missing credential", "localhost", true, "", invalid],
    ["empty credential", "localhost", true, ":", invalid],
  ] as const)(
    "Certificate and hostname both authenticate (%s)",
    (_label, host, trusted, password, error) => {
      const raw = `postgresql://fixture_owner${password}@${host}:${port}/postgres?sslmode=require`;
      const child = spawnSync(
        process.execPath,
        ["--import", "tsx", join(fixtures, "connect.mts")],
        {
          encoding: "utf8",
          timeout: timeout / 2,
          env: {
            ...process.env,
            DATABASE_SCHEMA_SHARED: "shared",
            DATABASE_SCHEMA_MAINNET: "mainnet",
            DATABASE_SCHEMA_PREPROD: "preprod",
            DATABASE_URL_UNPOOLED: raw,
            NETWORK_DEPLOY_CA_FILE: trusted ? ca : undefined,
          },
        },
      );
      expect(child.status).toBe(error ? 1 : 0);
      expect(child.stdout).toBe(error ? "" : "authenticated\n");
      expect(child.stderr.trimEnd()).toEqual(error);
    },
    timeout,
  );
});
