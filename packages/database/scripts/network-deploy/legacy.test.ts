import pg, { Client } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MIGRATE_DEPLOY_RETRY_DELAYS_MS,
  migrateDeployWithRetry,
} from "../../src/helpers/migrate-deploy-retry.js";
import { runDeployAttempt } from "../migrate-deploy.js";
import { refuseLegacyDeployOnPlacedDatabase } from "./legacy.js";

function clientWithQuery(run: () => Promise<unknown>): Pick<Client, "query"> {
  const db = new Client();
  vi.spyOn(db, "query").mockImplementation((() => run()) as never);
  return db;
}

it("returns when the catalog check reports false", async () => {
  const db = clientWithQuery(async () => ({ rows: [{ placed: false }] }));
  await expect(refuseLegacyDeployOnPlacedDatabase(db)).resolves.toBeUndefined();
});

it("propagates a query error", async () => {
  const failure = new Error("connection closed");
  const db = clientWithQuery(async () => {
    throw failure;
  });
  await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toBe(failure);
});

it.each([
  ["empty rows", { rows: [] }],
  ["extra rows", { rows: [{ placed: false }, { placed: false }] }],
  ["missing rows", {}],
  ["undefined result", undefined],
  ["null placed", { rows: [{ placed: null }] }],
  ["string false", { rows: [{ placed: "false" }] }],
  ["numeric zero", { rows: [{ placed: 0 }] }],
  ["missing column", { rows: [{}] }],
  ["true placed", { rows: [{ placed: true }] }],
])("refuses when the catalog check returns %s", async (_label, response) => {
  const db = clientWithQuery(async () => response);
  await expect(refuseLegacyDeployOnPlacedDatabase(db)).rejects.toThrow(
    /^legacy deploy refused: placed database$/,
  );
});

interface RuntimePgClient extends pg.Client {
  enableChannelBinding: boolean;
  connectionParameters: {
    statement_timeout?: number;
    query_timeout?: number;
    connect_timeout?: number;
  };
}

describe("legacy migrate deploy entry", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function stubPgClient(handlers: {
    connect?: (client: RuntimePgClient) => Promise<void>;
    query?: (client: RuntimePgClient) => Promise<unknown>;
    end?: () => Promise<void>;
  }) {
    const seen: RuntimePgClient[] = [];
    const closed: pg.Client[] = [];
    vi.spyOn(pg.Client.prototype, "connect").mockImplementation(async function (
      this: pg.Client,
    ) {
      const client = this as RuntimePgClient;
      seen.push(client);
      await handlers.connect?.(client);
    });
    vi.spyOn(pg.Client.prototype, "query").mockImplementation(async function (
      this: pg.Client,
    ) {
      const client = this as RuntimePgClient;
      return handlers.query
        ? handlers.query(client)
        : { rows: [{ placed: false }] };
    } as never);
    vi.spyOn(pg.Client.prototype, "end").mockImplementation(async function (
      this: pg.Client,
    ) {
      closed.push(this);
      await handlers.end?.();
    });
    return { seen, closed };
  }

  it("closes the client and runs Prisma when no placement record exists", async () => {
    vi.stubEnv(
      "DATABASE_URL_UNPOOLED",
      "postgresql://owner:secret@ep-direct.example.neon.tech/appdb?sslmode=require&channel_binding=require",
    );
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://other:secret@ep-pooler.example.neon.tech/otherdb?sslmode=require",
    );
    vi.stubEnv("PGHOST", "wrong-host");
    vi.stubEnv("PGPORT", "9999");
    vi.stubEnv("PGDATABASE", "wrong-db");
    vi.stubEnv("PGUSER", "wrong-user");
    vi.stubEnv("PGPASSWORD", "wrong-pw");
    vi.stubEnv("PGSSLMODE", "disable");
    const warnings = vi.spyOn(process, "emitWarning");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { seen, closed } = stubPgClient({});

    let closedBeforePrisma = false;
    const runPrisma = vi.fn(async () => {
      closedBeforePrisma = closed.length > 0;
      return { code: 0, output: "No pending migrations to apply." };
    });

    const result = await runDeployAttempt(runPrisma);

    expect(result).toEqual({
      code: 0,
      output: "No pending migrations to apply.",
    });
    expect(closedBeforePrisma).toBe(true);
    expect(closed).toEqual(seen);
    expect(errors).not.toHaveBeenCalled();
    expect(warnings).not.toHaveBeenCalled();
    expect(result.output).not.toContain(
      "legacy deploy refused: placed database",
    );
    expect(result.output).not.toContain(
      "This database already uses the Network layout.",
    );
    const [client] = seen;
    expect(client.host).toBe("ep-direct.example.neon.tech");
    expect(client.port).toBe(5432);
    expect(client.database).toBe("appdb");
    expect(client.user).toBe("owner");
    expect(client.ssl).toEqual({});
    expect(client.enableChannelBinding).toBe(true);
    expect(client.connectionParameters.statement_timeout).toBe(5_000);
    expect(client.connectionParameters.query_timeout).toBe(10_000);
    expect(client.connectionParameters.connect_timeout).toBe(5);
  });

  it("falls back to DATABASE_URL and ignores PGSSLMODE when unpooled is empty", async () => {
    vi.stubEnv("DATABASE_URL_UNPOOLED", "");
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://user:pw@localhost:5432/sokosumi?schema=public",
    );
    vi.stubEnv("PGSSLMODE", "require");
    const { seen, closed } = stubPgClient({});
    const runPrisma = vi.fn(async () => ({ code: 0, output: "" }));

    const result = await runDeployAttempt(runPrisma);

    expect(result.code).toBe(0);
    expect(closed).toEqual(seen);
    expect(seen[0].host).toBe("localhost");
    expect(seen[0].ssl).toBe(false);
    expect(seen[0].enableChannelBinding).toBe(false);
  });

  it.each([
    ["placed database", { rows: [{ placed: true }] }],
    ["malformed catalog response", { rows: [] }],
  ])(
    "exits non-zero without starting Prisma or retrying on a %s",
    async (_label, response) => {
      vi.stubEnv(
        "DATABASE_URL_UNPOOLED",
        "postgresql://user:secret@localhost:5432/sokosumi",
      );
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const { seen, closed } = stubPgClient({ query: async () => response });
      const runPrisma = vi.fn(async () => ({ code: 0, output: "" }));
      const wait = vi.fn(async () => {});
      const log = vi.fn();

      const code = await migrateDeployWithRetry({
        run: () => runDeployAttempt(runPrisma),
        wait,
        log,
        delaysMs: [1, 2],
      });

      expect(code).toBe(1);
      expect(runPrisma).not.toHaveBeenCalled();
      expect(wait).not.toHaveBeenCalled();
      expect(closed).toEqual(seen);
      expect(errors).toHaveBeenCalledWith(
        "legacy deploy refused: placed database\nThis database already uses the Network layout. Merge main into this branch after the Network switch has merged, then deploy again.",
      );
    },
  );

  it.each([
    [
      "ECONNREFUSED",
      Object.assign(new Error("connect ECONNREFUSED"), {
        code: "ECONNREFUSED",
      }),
    ],
    [
      "AggregateError ECONNREFUSED",
      new AggregateError(
        [Object.assign(new Error("refused"), { code: "ECONNREFUSED" })],
        "",
      ),
    ],
    ["connect timeout", new Error("timeout expired")],
    ["query timeout", new Error("Query read timeout")],
    [
      "statement timeout",
      Object.assign(new Error("canceling statement"), { code: "57014" }),
    ],
    [
      "server starting up",
      Object.assign(new Error("not ready"), { code: "57P03" }),
    ],
  ])(
    "starts no Prisma child and retries on %s, then runs Prisma once reachable",
    async (_label, failure) => {
      vi.stubEnv(
        "DATABASE_URL_UNPOOLED",
        "postgresql://user:secret@localhost:5432/sokosumi",
      );
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      let failedOnce = false;
      const { seen, closed } = stubPgClient({
        connect: async () => {
          if (!failedOnce) {
            failedOnce = true;
            throw failure;
          }
        },
        end: async () => {
          if (seen.length === 1) throw new Error("already closed");
        },
      });
      const runPrisma = vi.fn(async () => ({ code: 0, output: "applied" }));
      const wait = vi.fn(async (_ms: number) => {});
      const log = vi.fn();

      const code = await migrateDeployWithRetry({
        run: () => runDeployAttempt(runPrisma),
        wait,
        log,
      });

      expect(code).toBe(0);
      expect(runPrisma).toHaveBeenCalled();
      expect(wait.mock.calls.map(([ms]) => ms)).toEqual(
        MIGRATE_DEPLOY_RETRY_DELAYS_MS.slice(0, 1),
      );
      expect(closed).toEqual(seen);
      for (const [message] of errors.mock.calls) {
        expect(String(message)).not.toContain("secret");
      }
    },
  );

  it.each([
    [
      "authentication failure",
      Object.assign(new Error("password failed"), { code: "28P01" }),
    ],
    [
      "missing database",
      Object.assign(new Error("database missing"), { code: "3D000" }),
    ],
    [
      "TLS certificate mismatch",
      Object.assign(new Error("cert mismatch"), {
        code: "ERR_TLS_CERT_ALTNAME_INVALID",
      }),
    ],
  ])(
    "fails closed without starting Prisma or retrying on %s",
    async (_label, failure) => {
      vi.stubEnv(
        "DATABASE_URL_UNPOOLED",
        "postgresql://user:secret@localhost:5432/sokosumi",
      );
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const { seen, closed } = stubPgClient({
        connect: async () => {
          throw failure;
        },
      });
      const runPrisma = vi.fn(async () => ({ code: 0, output: "" }));
      const wait = vi.fn(async () => {});

      const code = await migrateDeployWithRetry({
        run: () => runDeployAttempt(runPrisma),
        wait,
        log: vi.fn(),
        delaysMs: [1, 2],
      });

      expect(code).toBe(1);
      expect(runPrisma).not.toHaveBeenCalled();
      expect(wait).not.toHaveBeenCalled();
      expect(closed).toEqual(seen);
      for (const [message] of errors.mock.calls) {
        expect(String(message)).not.toContain("secret");
      }
    },
  );

  it("fails closed without starting Prisma or retrying when no URL is set", async () => {
    vi.stubEnv("DATABASE_URL_UNPOOLED", "");
    vi.stubEnv("DATABASE_URL", "");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const runPrisma = vi.fn(async () => ({ code: 0, output: "" }));
    const wait = vi.fn(async () => {});

    const code = await migrateDeployWithRetry({
      run: () => runDeployAttempt(runPrisma),
      wait,
      log: vi.fn(),
      delaysMs: [1, 2],
    });

    expect(code).toBe(1);
    expect(runPrisma).not.toHaveBeenCalled();
    expect(wait).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledWith("[prisma] placement check failed");
  });
});
