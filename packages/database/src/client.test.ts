import { Client, Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createPrismaClient } from "./client.js";

const DATABASE_URL = "postgresql://test:test@localhost:5432/test";
const QUERY_RESULT = {
  command: "SELECT",
  rowCount: 1,
  oid: 0,
  fields: [
    {
      name: "value",
      tableID: 0,
      columnID: 0,
      dataTypeID: 23,
      dataTypeSize: 4,
      dataTypeModifier: -1,
      format: "text",
    },
  ],
  rows: [[42]],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createPrismaClient", () => {
  it("queries through a connection string for scripts and tests", async () => {
    vi.spyOn(Pool.prototype, "query").mockImplementation(() =>
      Promise.resolve(QUERY_RESULT),
    );
    const prisma = createPrismaClient(DATABASE_URL);
    try {
      await expect(prisma.$queryRaw`SELECT 42 AS value`).resolves.toEqual([
        { value: 42 },
      ]);
    } finally {
      await prisma.$disconnect();
    }
  });

  it("rejects an undefined deleteMany filter before reaching PostgreSQL", async () => {
    const pool = new Pool({ connectionString: DATABASE_URL });
    const query = vi.spyOn(pool, "query").mockImplementation(() =>
      Promise.resolve({
        ...QUERY_RESULT,
        command: "DELETE",
        fields: [],
        rows: [],
      }),
    );
    const prisma = createPrismaClient(pool);
    try {
      await expect(
        prisma.user.deleteMany({ where: { id: undefined } }),
      ).rejects.toThrow("explicitly `undefined` values are not allowed");
      expect(query).not.toHaveBeenCalled();
    } finally {
      await prisma.$disconnect();
      await pool.end();
    }
  });

  it("queries through a supplied pool without closing the caller's pool", async () => {
    const pool = new Pool({ connectionString: DATABASE_URL });
    vi.spyOn(pool, "query").mockImplementation(() =>
      Promise.resolve(QUERY_RESULT),
    );
    const prisma = createPrismaClient(pool);
    try {
      await expect(prisma.$queryRaw`SELECT 42 AS value`).resolves.toEqual([
        { value: 42 },
      ]);
      await prisma.$disconnect();
      expect(pool.ended).toBe(false);
      await expect(pool.query("SELECT 42 AS value")).resolves.toEqual(
        QUERY_RESULT,
      );
    } finally {
      await prisma.$disconnect();
      await pool.end();
    }
  });

  it("reports idle pool errors and preserves query failures", async () => {
    const pool = new Pool({ connectionString: DATABASE_URL });
    const error = new Error("Connection terminated unexpectedly");
    vi.spyOn(pool, "query").mockImplementation(() => Promise.reject(error));
    const onPoolError = vi.fn();
    const prisma = createPrismaClient(pool, { onPoolError });
    try {
      await prisma.$connect();
      pool.emit("error", error);
      expect(onPoolError).toHaveBeenCalledWith(error);
      await expect(prisma.$queryRaw`SELECT 42 AS value`).rejects.toThrow(
        "Connection terminated unexpectedly",
      );
    } finally {
      await prisma.$disconnect();
      await pool.end();
    }
  });

  it("names the given schema in model queries, public when none is given", async () => {
    const pool = new Pool({ connectionString: DATABASE_URL });
    const query = vi
      .spyOn(pool, "query")
      .mockImplementation(() =>
        Promise.resolve({ ...QUERY_RESULT, fields: [], rows: [] }),
      );
    const sqlFor = async (schema?: string) => {
      query.mockClear();
      const prisma = createPrismaClient(pool, schema ? { schema } : undefined);
      try {
        await prisma.lock.findFirst({ where: { key: "k" } });
      } finally {
        await prisma.$disconnect();
      }
      const calls: unknown[][] = query.mock.calls;
      const config = calls[0]?.[0] as string | { text: string } | undefined;
      return typeof config === "string" ? config : config?.text;
    };
    try {
      const unnamed = await sqlFor();
      expect(unnamed).toContain('"public"."Lock"');
      expect(await sqlFor("public")).toBe(unnamed);
      expect(await sqlFor("preprod")).toContain('"preprod"."Lock"');
    } finally {
      await pool.end();
    }
  });

  it.each(["COMMIT", "ROLLBACK"] as const)(
    "runs a transaction's queries one at a time before %s",
    async (end) => {
      const pool = new Pool({ connectionString: DATABASE_URL });
      const connection = Object.assign(new Client(), { release: vi.fn() });
      vi.spyOn(pool, "connect").mockImplementation(() =>
        Promise.resolve(connection),
      );
      // A connection that refuses a query while another is still running, as
      // `pg` 9 will; `pg` 8 only warns.
      let running = false;
      const statements: string[] = [];
      const readFailure = new Error("Session relation read failed");
      vi.spyOn(connection, "query").mockImplementation(((config: unknown) => {
        if (running) {
          return Promise.reject(
            new Error("client.query() while another query runs"),
          );
        }
        running = true;
        const text =
          typeof config === "string"
            ? config
            : (config as { text: string }).text;
        statements.push(text);
        // One user, so Prisma goes on to load each included relation.
        const field = QUERY_RESULT.fields[0];
        const result = /FROM "public"."user"/.test(text)
          ? {
              ...QUERY_RESULT,
              fields: [{ ...field, name: "id", dataTypeID: 25 }],
              rows: [["user-1"]],
            }
          : /COUNT/.test(text)
            ? {
                ...QUERY_RESULT,
                fields: [{ ...field, name: "_count$_all", dataTypeID: 20 }],
                rows: [["0"]],
              }
            : { ...QUERY_RESULT, fields: [], rows: [] };
        return new Promise((resolve, reject) =>
          setImmediate(() => {
            running = false;
            if (
              end === "ROLLBACK" &&
              text.includes('FROM "public"."session"') &&
              !text.includes("COUNT")
            ) {
              reject(readFailure);
            } else {
              resolve(result);
            }
          }),
        );
      }) as never);
      const prisma = createPrismaClient(pool);
      try {
        // Prisma loads each relation of an `include` (or `select`) with its own query, all
        // started together; in a transaction they share the one connection.
        // A batch of one skips the transaction, so the batch also counts.
        const transaction = prisma.$transaction([
          prisma.user.findMany({
            where: { id: "user-1" },
            select: { id: true, sessions: true, accounts: true, members: true },
          }),
          prisma.session.count(),
        ]);
        if (end === "ROLLBACK") {
          await expect(transaction).rejects.toThrow(readFailure.message);
        } else {
          const [users] = await transaction;
          expect(users).toMatchObject([
            { id: "user-1", sessions: [], accounts: [], members: [] },
          ]);
          expect(statements).toHaveLength(7);
        }
        expect(statements[0]).toBe("BEGIN");
        expect(statements.at(-1)).toBe(end);
        expect(connection.release).toHaveBeenCalledOnce();
      } finally {
        await prisma.$disconnect();
        await pool.end();
      }
    },
  );

  it("reports errors from a connection checked out by a transaction", async () => {
    const pool = new Pool({ connectionString: DATABASE_URL });
    const connection = Object.assign(new Client(), { release: vi.fn() });
    vi.spyOn(pool, "connect").mockImplementation(() =>
      Promise.resolve(connection),
    );
    vi.spyOn(connection, "query").mockImplementation(() =>
      Promise.resolve(QUERY_RESULT),
    );
    const onConnectionError = vi.fn();
    const prisma = createPrismaClient(pool, { onConnectionError });
    const error = new Error("Transaction connection terminated unexpectedly");
    try {
      await prisma.$transaction(async () => {
        connection.emit("error", error);
        expect(onConnectionError).toHaveBeenCalledWith(error);
      });
    } finally {
      await prisma.$disconnect();
      await pool.end();
    }
  });
});
