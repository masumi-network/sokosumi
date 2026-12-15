import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client, escapeIdentifier as ident } from "pg";

const databaseDir = fileURLToPath(new URL("../..", import.meta.url));

/** Keep Prisma and libpq diagnostics (which can include the connection URL) out of test output. */
export function run(program: string, args: string[], url: URL, input?: Buffer) {
  const result = spawnSync(program, args, {
    cwd: databaseDir,
    env: {
      ...process.env,
      DATABASE_URL: url.href,
      DATABASE_URL_UNPOOLED: url.href,
      NETWORK_DEPLOY_TARGET: url.href,
      PGHOSTADDR: "127.0.0.1",
      PSQL: "psql",
      PG_DUMP: "pg_dump",
    },
    input,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 240_000,
  });
  assert.equal(
    result.status,
    0,
    `${program} failed (status ${result.status}, signal ${result.signal})`,
  );
  return result.stdout;
}

export async function connect(url: URL) {
  const client = new Client({
    connectionString: url.href,
    statement_timeout: 30_000,
  });
  await client.connect();
  return client;
}

export class ReplayFixture {
  private readonly owned: string[] = [];
  constructor(
    readonly admin: Client,
    private readonly endpoint: URL,
  ) {}

  static async open(direct: string) {
    assert.ok(
      URL.canParse(direct),
      "expected a direct loopback maintenance database",
    );
    const url = new URL(direct);
    assert.ok(
      url.protocol === "postgresql:" &&
        url.hostname === "127.0.0.1" &&
        url.pathname === "/postgres" &&
        !url.search &&
        !url.hash,
      "expected a direct loopback postgres maintenance database",
    );
    return new ReplayFixture(await connect(url), url);
  }

  async create(template = "template0") {
    const name = `seed_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    await this.admin.query(
      `CREATE DATABASE ${ident(name)} TEMPLATE ${ident(template)}`,
    );
    this.owned.push(name);
    return new URL(name, this.endpoint);
  }

  async close() {
    try {
      for (const name of this.owned.toReversed()) {
        await this.admin.query(`DROP DATABASE ${ident(name)} WITH (FORCE)`);
      }
    } finally {
      await this.admin.end();
    }
  }
}
