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
  let fixture: ReturnType<typeof launch>;
  let closed: Promise<unknown>;
  function launch() {
    return spawn(
      "bash",
      [join(fixtures, "destination-postgres.sh"), String(port)],
      {
        stdio: ["pipe", "pipe", "inherit"],
      },
    );
  }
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
    fixture = launch();
    closed = once(fixture, "close");
    const lines = createInterface({ input: fixture.stdout });
    try {
      const cert = await lines[Symbol.asyncIterator]().next();
      if (cert.done) throw new Error("TLS fixture did not start");
      await writeFile(ca, Buffer.from(cert.value, "base64"), { mode: 0o600 });
    } finally {
      lines.close();
    }
  }, timeout);
  afterAll(async () => {
    fixture?.stdin.end();
    try {
      if (closed) expect(await closed).toEqual([0, null]);
    } finally {
      if (scratch) await rm(scratch, { recursive: true });
    }
  }, timeout);

  it(
    "Certificate and hostname both authenticate",
    () => {
      function probe(host: string, trusted: boolean) {
        const raw = `postgresql://fixture_owner:secret_canary@${host}:${port}/postgres?sslmode=require`;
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
              NODE_EXTRA_CA_CERTS: trusted ? ca : undefined,
            },
          },
        );
        const output = child.stdout + child.stderr;
        for (const secret of [
          raw,
          host,
          "fixture_owner",
          "secret_canary",
          "postgresql://",
          "Warning",
        ])
          expect(output).not.toContain(secret);
        return {
          status: child.status,
          stdout: child.stdout.trim(),
          stderr: child.stderr.trim(),
        };
      }
      expect(probe("localhost", true)).toEqual({
        status: 0,
        stdout: "authenticated",
        stderr: "",
      });
      expect(probe("localhost", false)).toMatchObject({
        status: 1,
        stdout: "",
        stderr: expect.stringMatching(
          /operation failed \[(UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY)\]/,
        ),
      });
      expect(probe("127.0.0.1", true)).toMatchObject({
        status: 1,
        stdout: "",
        stderr: "operation failed [ERR_TLS_CERT_ALTNAME_INVALID].",
      });
    },
    timeout,
  );
});
