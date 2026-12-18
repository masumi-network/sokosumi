import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it, vi } from "vitest";
import { NETWORK_TO_SHARED_KEYS } from "../../../apps/core/src/lib/db/crossing-keys.ts";
import {
  applyUrlsToProcessEnv,
  readUrlsFile,
  upsertEnvLines,
  writeEnvFile,
} from "../apply-env.mjs";
import {
  assertAgentBranchSafety,
  assertAgentFixtureSafety,
} from "../assert-agent-database.mjs";
import {
  AUTH_FIXTURES,
  FIXTURE_PASSWORD,
  fixtureWantsPreprod,
} from "../fixtures.mjs";
import {
  agentBranchName,
  expiresAtIso,
  extractAgentIdsFromText,
  IDLE_TTL_MS,
  isAgentBranchName,
  isAgentRunId,
} from "../names.mjs";
import {
  assertPreviewBranchResettable,
  deleteBranch,
  findBranchByName,
  previewParentDigest,
  readNeonConfig,
  resolveParentBranch,
  retryWhileLocked,
  waitForOperations,
} from "../neon-api.mjs";
import { provisionAgentBranch, runMigrations } from "../provision.mjs";
import {
  clearUnwantedOrganizationMemberships,
  PREPROD_FIXTURE_REASON,
  resetUnwantedPersonalWorkspace,
  seedAuthFixtures,
  seedDatabase,
  seedPlaywrightUser,
  setFixturePreprodAccess,
  throwIfZeroWorkspaceResetFailed,
} from "../seed-auth-fixtures.mjs";
import { parseArgs, sameRepoPullRequestBodies } from "../teardown.mjs";

describe("names", () => {
  it("builds agent branch names with stable prefix", () => {
    const id = "bc-bc5212fe-8ee2-4bfa-9e8d-85e27cb47e48";
    assert.equal(agentBranchName(id), `cloud-agent-${id}`);
    assert.equal(isAgentBranchName(agentBranchName(id)), true);
    assert.equal(isAgentBranchName("main"), false);
    assert.equal(isAgentBranchName("production"), false);
    assert.equal(isAgentBranchName("preview/pr-1"), false);
  });

  it("validates agent run ids", () => {
    assert.equal(isAgentRunId("bc-bc5212fe-8ee2-4bfa-9e8d-85e27cb47e48"), true);
    assert.equal(isAgentRunId("main"), false);
    assert.equal(isAgentRunId(""), false);
  });

  it("extracts agent ids from PR bodies and cursor links", () => {
    const text = `
Linear Issue: SOK-651
https://cursor.com/agents/bc-0c091101-a060-4ad6-856c-c903c59dde1b
also bc-bc5212fe-8ee2-4bfa-9e8d-85e27cb47e48 and again
bc-0c091101-a060-4ad6-856c-c903c59dde1b
`;
    assert.deepEqual(extractAgentIdsFromText(text), [
      "bc-0c091101-a060-4ad6-856c-c903c59dde1b",
      "bc-bc5212fe-8ee2-4bfa-9e8d-85e27cb47e48",
    ]);
    assert.deepEqual(extractAgentIdsFromText(""), []);
  });

  it("computes 72h Neon expires_at timestamps", () => {
    const now = Date.parse("2026-07-22T12:00:00.000Z");
    assert.equal(expiresAtIso(now), "2026-07-25T12:00:00.000Z");
    assert.equal(IDLE_TTL_MS, 72 * 60 * 60 * 1000);
  });
});

describe("readNeonConfig", () => {
  it("returns null when secrets missing", () => {
    assert.equal(readNeonConfig({}), null);
    assert.equal(readNeonConfig({ NEON_API_KEY: "k" }), null);
  });

  it("defaults parent branch to main", () => {
    assert.deepEqual(
      readNeonConfig({
        NEON_API_KEY: "k",
        NEON_PROJECT_ID: "proj",
      }),
      {
        apiKey: "k",
        projectId: "proj",
        parentBranchName: "main",
        parentBranchExplicit: false,
        databaseName: "neondb",
        roleName: "neondb_owner",
      },
    );
  });
});

describe("upsertEnvLines", () => {
  it("replaces existing DATABASE_URL and adds unpooled", () => {
    const input = "FOO=1\nDATABASE_URL=old\nBAR=2\n";
    const out = upsertEnvLines(input, {
      DATABASE_URL: "new",
      DATABASE_URL_UNPOOLED: "new-direct",
    });
    assert.match(out, /^DATABASE_URL=new$/m);
    assert.match(out, /^DATABASE_URL_UNPOOLED=new-direct$/m);
    assert.match(out, /^FOO=1$/m);
    assert.doesNotMatch(out, /old/);
  });
});

const AGENT_BRANCH_NAME = "cloud-agent-bc-bc5212fe-8ee2-4bfa-9e8d-85e27cb47e48";
const AGENT_HOST = "ep-agent.us-east-1.aws.neon.tech";
const AGENT_URL = `postgresql://u:p@${AGENT_HOST}/neondb`;
const AGENT_POOLED_URL = AGENT_URL.replace("ep-agent", "ep-agent-pooler");

it("gives the migration child both verified URLs even when the ambient URLs target another branch", () => {
  vi.stubEnv("DATABASE_URL", AGENT_POOLED_URL.replace("ep-agent", "ep-other"));
  vi.stubEnv(
    "DATABASE_URL_UNPOOLED",
    AGENT_URL.replace("ep-agent", "ep-other"),
  );
  const spawn = vi.fn(() => ({ status: 0 }));
  runMigrations(
    { databaseUrl: AGENT_POOLED_URL, databaseUrlUnpooled: AGENT_URL },
    spawn,
    "parent-digest",
  );
  const [command, args, { env }] = spawn.mock.lastCall;
  assert.equal(command, "pnpm");
  assert.deepEqual(args, [
    "exec",
    "tsx",
    "packages/database/scripts/network-deploy/migrate-deploy-network.ts",
  ]);
  assert.equal(env.DATABASE_URL, AGENT_POOLED_URL);
  assert.equal(env.DATABASE_URL_UNPOOLED, AGENT_URL);
});

describe("assertAgentFixtureSafety", () => {
  it("allows the verified branch's direct and pooled URLs", () => {
    for (const databaseUrl of [AGENT_URL, AGENT_POOLED_URL]) {
      assert.doesNotThrow(() => {
        assertAgentFixtureSafety({
          branchName: AGENT_BRANCH_NAME,
          databaseUrl,
          databaseUrlUnpooledHost: AGENT_HOST,
        });
      });
    }
  });

  it("blocks a manual seed whose ambient direct URL selects another branch", () => {
    const { databaseUrl } = seedDatabase(undefined, {
      DATABASE_URL: AGENT_POOLED_URL,
      DATABASE_URL_UNPOOLED: AGENT_URL.replace("ep-agent", "ep-other"),
    });
    assert.throws(
      () =>
        assertAgentFixtureSafety({
          branchName: AGENT_BRANCH_NAME,
          databaseUrl,
          databaseUrlUnpooledHost: AGENT_HOST,
          force: true,
        }),
      /selected database URL does not match the verified agent branch endpoint/,
    );
  });

  it("blocks a URL whose host query parameter overrides the verified host", () => {
    assert.throws(
      () =>
        assertAgentFixtureSafety({
          branchName: AGENT_BRANCH_NAME,
          databaseUrl: `${AGENT_URL}?host=ep-other.us-east-1.aws.neon.tech`,
          databaseUrlUnpooledHost: AGENT_HOST,
        }),
      /selected database URL must omit host, endpoint, database and role overrides/,
    );
  });

  it("blocks a seed from older state without a verified endpoint", () => {
    assert.throws(
      () =>
        assertAgentFixtureSafety({
          branchName: AGENT_BRANCH_NAME,
          databaseUrl: AGENT_URL,
        }),
      /provision state has no verified endpoint.*pnpm db:up/,
    );
  });

  it("blocks production/main branch names", () => {
    assert.throws(
      () =>
        assertAgentFixtureSafety({
          branchName: "main",
          databaseUrl: AGENT_URL,
        }),
      /Auth fixtures blocked: refusing fixtures on non-agent branch "main"/,
    );
  });

  it("blocks missing branch without force", () => {
    assert.throws(
      () =>
        assertAgentFixtureSafety({
          branchName: null,
          databaseUrl: AGENT_URL,
        }),
      /Auth fixtures blocked: missing cloud-agent branch name in provision state/,
    );
  });

  it("blocks force without agent branch on remote hosts", () => {
    assert.throws(
      () =>
        assertAgentFixtureSafety({
          branchName: null,
          databaseUrl: AGENT_URL,
          force: true,
        }),
      /Auth fixtures blocked: CLOUD_AGENT_DB_FORCE fixtures require cloud-agent-\* branch state \(or localhost\)/,
    );
  });

  it("allows force on localhost for dry-runs", () => {
    assert.doesNotThrow(() => {
      assertAgentFixtureSafety({
        branchName: null,
        databaseUrl: "postgresql://sokosumi:sokosumi@localhost:5432/core",
        force: true,
      });
    });
  });

  it("blocks force on a local URL with a remote host override", () => {
    assert.throws(
      () =>
        assertAgentFixtureSafety({
          databaseUrl: `postgresql://u:p@localhost:5432/core?host=${AGENT_HOST}`,
          force: true,
        }),
      /fixtures require cloud-agent-\* branch state/,
    );
  });
});

describe("seedPlaywrightUser", () => {
  it.each([
    ["false", "postgresql://localhost:5432/sokosumi"],
    ["false", "postgresql://localhost/soko_e2e?host=remote.invalid"],
    ["false", "postgresql://user:password@postgres:5432/soko_e2e"],
    ["true", "postgresql://user:password@postgres:5432/sokosumi"],
    ["true", "postgresql://remote.invalid/soko_e2e"],
  ])(
    "rejects unsafe targets with GITHUB_ACTIONS=%s and URL %s",
    async (actions, url) => {
      vi.stubEnv("GITHUB_ACTIONS", actions);
      vi.stubEnv("DATABASE_URL", url);
      try {
        await assert.rejects(
          seedPlaywrightUser(),
          /Auth fixtures blocked|disposable local soko_e2e/,
        );
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
});

describe("auth fixtures", () => {
  it("exposes known emails and password for agents", () => {
    assert.equal(FIXTURE_PASSWORD.length >= 8, true);
    assert.equal(AUTH_FIXTURES.length >= 1, true);
    for (const fixture of AUTH_FIXTURES) {
      assert.match(fixture.email, /@sokosumi\.test$/);
    }
  });

  it("includes one platform admin", () => {
    const admins = AUTH_FIXTURES.filter((fixture) => fixture.role === "admin");
    assert.equal(admins.length, 1);
    assert.equal(admins[0]?.email, "admin@sokosumi.test");
  });

  it("includes a zero-workspace fixture without org or personal workspace", () => {
    const zero = AUTH_FIXTURES.find(
      (fixture) => fixture.email === "zero@sokosumi.test",
    );
    assert.ok(zero, "missing zero@sokosumi.test fixture");
    assert.equal(zero.name, "Zero Workspace");
    assert.equal(zero.role, "user");
    assert.equal(zero.organization ?? null, null);
    assert.equal(zero.createPersonalWorkspace, false);
  });

  it("gives org-enabled fixtures unique organization slugs", () => {
    const slugs = new Set();
    for (const fixture of AUTH_FIXTURES) {
      if (fixture.organization == null) {
        continue;
      }
      assert.match(fixture.organization.slug, /^[a-z0-9-]+$/);
      assert.ok(fixture.organization.name.length >= 1);
      assert.equal(
        slugs.has(fixture.organization.slug),
        false,
        `duplicate org slug: ${fixture.organization.slug}`,
      );
      slugs.add(fixture.organization.slug);
    }
    assert.ok(slugs.size >= 1, "expected at least one org-enabled fixture");
  });
});

const SPLIT_LAYOUT = {
  DATABASE_SCHEMA_SHARED: "shared",
  DATABASE_SCHEMA_MAINNET: "mainnet",
  DATABASE_SCHEMA_PREPROD: "preprod",
};
const SHARED = (table) => `"shared"."${table}"`;
const NETWORKS = ["mainnet", "preprod"];

/** A client that records each statement with its values. */
function recordingClient(queries, onQuery = () => {}) {
  return {
    async query(sql, values) {
      queries.push(values ? [sql, values] : sql);
      onQuery(sql);
      return { rowCount: 0 };
    },
  };
}

describe("seedDatabase", () => {
  const PROVISIONED = {
    databaseUrl: "postgresql://agent@pooled.test/db",
    databaseUrlUnpooled: "postgresql://agent@direct.test/db",
  };
  const OTHER = "postgresql://user@other.test/db";

  it("seeds the URL the caller passes, else the environment's direct URL, else its pooled URL", () => {
    const env = {
      DATABASE_URL: PROVISIONED.databaseUrl,
      DATABASE_URL_UNPOOLED: OTHER,
    };
    assert.deepEqual(seedDatabase(PROVISIONED.databaseUrlUnpooled, env), {
      databaseUrl: PROVISIONED.databaseUrlUnpooled,
    });
    assert.deepEqual(seedDatabase("  ", env), { databaseUrl: OTHER });
    assert.deepEqual(seedDatabase(undefined, { DATABASE_URL: OTHER }), {
      databaseUrl: OTHER,
    });
  });

  it("with-db.mjs gives its command the provisioned URLs and the split schema names", async (t) => {
    const repoRoot = await mkdtemp(path.join(tmpdir(), "agent-db-seed-"));
    t.onTestFinished(() => rm(repoRoot, { recursive: true, force: true }));
    await writeEnvFile(repoRoot, PROVISIONED);
    const env = {
      DATABASE_URL: OTHER,
      DATABASE_SCHEMA_SHARED: "public",
      DATABASE_SCHEMA_MAINNET: "public",
      DATABASE_SCHEMA_PREPROD: "public",
    };
    applyUrlsToProcessEnv(await readUrlsFile(repoRoot), env);

    assert.deepEqual(env, {
      DATABASE_URL: PROVISIONED.databaseUrl,
      DATABASE_URL_UNPOOLED: PROVISIONED.databaseUrlUnpooled,
      ...SPLIT_LAYOUT,
    });
    assert.equal(
      seedDatabase(undefined, env).databaseUrl,
      PROVISIONED.databaseUrlUnpooled,
    );
  });
});

const ZERO = { userId: "user-zero", email: "zero@sokosumi.test" };
const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const BOT_ID = "33333333-3333-4333-8333-333333333333";

/**
 * A client that answers the reads of the workspace reset: the zero fixture
 * owns one Workspace with one Project and one Soko Bot, and `answerRow(sql)`
 * says which Network read finds a row.
 */
function workspaceClient(
  queries,
  { answerRow = () => false, fail = () => {} } = {},
) {
  return {
    async query(sql, values) {
      queries.push(values ? [sql, values] : sql);
      fail(sql);
      if (sql.startsWith('SELECT id FROM "shared"."workspace"')) {
        return { rowCount: 1, rows: [{ id: WORKSPACE_ID }] };
      }
      if (sql.startsWith('SELECT id FROM "shared"."project"')) {
        return { rowCount: 1, rows: [{ id: PROJECT_ID }] };
      }
      if (sql.startsWith('SELECT id FROM "shared"."soko_bot"')) {
        return { rowCount: 1, rows: [{ id: BOT_ID }] };
      }
      if (sql.startsWith("SELECT 1 FROM")) {
        return { rowCount: answerRow(sql) ? 1 : 0, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    },
  };
}

const OWNED_KEYS = NETWORK_TO_SHARED_KEYS.filter(([, , , , , , owners]) =>
  owners.includes("personal workspace"),
);

/** The reads of one Network schema, in Core's key order. */
function networkReads(schema) {
  const idsOf = {
    workspace: WORKSPACE_ID,
    project: PROJECT_ID,
    soko_bot: BOT_ID,
  };
  return OWNED_KEYS.map(([child, [column], parent]) => [
    `SELECT 1 FROM "${schema}"."${child}" WHERE "${column}" = ANY($1::uuid[]) LIMIT 1`,
    [[idsOf[parent]]],
  ]);
}

const ZERO_READS = [
  ['SELECT id FROM "shared"."workspace" WHERE "userId" = $1', ["user-zero"]],
  [
    'SELECT id FROM "shared"."project" WHERE "workspaceId" = ANY($1::uuid[])',
    [[WORKSPACE_ID]],
  ],
  [
    `SELECT id FROM "shared"."soko_bot"
     WHERE "projectId" = ANY($1::uuid[]) OR "workspaceId" = ANY($2::uuid[])`,
    [[PROJECT_ID], [WORKSPACE_ID]],
  ],
];

describe("resetUnwantedPersonalWorkspace", () => {
  const DELETE_WORKSPACE = [
    'DELETE FROM "shared"."workspace" WHERE "userId" = $1',
    ["user-zero"],
  ];

  it("deletes the personal workspace inside a savepoint", async () => {
    const queries = [];

    const result = await resetUnwantedPersonalWorkspace(
      workspaceClient(queries),
      ZERO,
      SHARED,
      NETWORKS,
    );

    assert.equal(result.reset, true);
    assert.deepEqual(queries, [
      "SAVEPOINT zero_workspace_reset",
      ...ZERO_READS,
      ...networkReads("mainnet"),
      ...networkReads("preprod"),
      DELETE_WORKSPACE,
      "RELEASE SAVEPOINT zero_workspace_reset",
    ]);
  });

  it("deletes nothing when a row of either Network points at the Workspace", async () => {
    for (const schema of ["mainnet", "preprod"]) {
      for (const [child, [column]] of OWNED_KEYS) {
        const queries = [];
        const logs = [];
        vi.spyOn(console, "log").mockImplementation((line) => logs.push(line));

        const result = await resetUnwantedPersonalWorkspace(
          workspaceClient(queries, {
            answerRow: (sql) =>
              sql.includes(`"${schema}"."${child}" WHERE "${column}"`),
          }),
          ZERO,
          SHARED,
          NETWORKS,
        );

        assert.equal(result.reset, false, `${schema} ${child}.${column}`);
        assert.equal(
          queries.some((query) => String(query[0]).startsWith("DELETE")),
          false,
        );
        assert.equal(
          queries.at(-1),
          "ROLLBACK TO SAVEPOINT zero_workspace_reset",
        );
        const line = logs.join("\n");
        assert.ok(line.includes(`"${schema}"."${child}"`), line);
        assert.ok(line.includes(column), line);
        for (const id of [WORKSPACE_ID, PROJECT_ID, BOT_ID, "user-zero"]) {
          assert.equal(line.includes(id), false, line);
        }
        vi.restoreAllMocks();
      }
    }
  });

  it("deletes nothing when a read fails", async () => {
    const queries = [];
    const result = await resetUnwantedPersonalWorkspace(
      workspaceClient(queries, {
        fail: (sql) => {
          if (sql.startsWith('SELECT id FROM "shared"."soko_bot"')) {
            throw new Error("canceling statement due to statement timeout");
          }
        },
      }),
      ZERO,
      SHARED,
      NETWORKS,
    );

    assert.equal(result.reset, false);
    assert.equal(
      queries.some((query) => String(query[0]).startsWith("DELETE")),
      false,
    );
    assert.equal(queries.at(-1), "ROLLBACK TO SAVEPOINT zero_workspace_reset");
  });

  it("deletes nothing after any interrupted parent or Network read", async () => {
    for (const [statement] of [
      ...ZERO_READS,
      ...networkReads("mainnet"),
      ...networkReads("preprod"),
    ]) {
      const queries = [];
      const result = await resetUnwantedPersonalWorkspace(
        workspaceClient(queries, {
          fail: (sql) => {
            if (sql === statement) throw new Error("fixture read interrupted");
          },
        }),
        ZERO,
        SHARED,
        NETWORKS,
      );
      assert.equal(result.reset, false);
      assert.equal(
        queries.some((query) => query[0] === DELETE_WORKSPACE[0]),
        false,
      );
      assert.equal(
        queries.at(-1),
        "ROLLBACK TO SAVEPOINT zero_workspace_reset",
      );
    }
  });

  it("sends no Network query for an empty parent list", async () => {
    const queries = [];
    const client = {
      async query(sql, values) {
        queries.push(values ? [sql, values] : sql);
        return { rowCount: 0, rows: [] };
      },
    };
    assert.deepEqual(
      await resetUnwantedPersonalWorkspace(client, ZERO, SHARED, NETWORKS),
      { reset: true },
    );
    assert.deepEqual(queries, [
      "SAVEPOINT zero_workspace_reset",
      ZERO_READS[0],
      DELETE_WORKSPACE,
      "RELEASE SAVEPOINT zero_workspace_reset",
    ]);
  });

  it("refuses a key owned by a personal workspace delete whose parent it does not read", async () => {
    const queries = [];
    const unknown = [
      ...OWNED_KEYS,
      [
        "Job",
        ["creatorCoworkerId"],
        "coworker",
        "Restrict",
        "Cascade",
        true,
        ["personal workspace"],
      ],
    ];

    await assert.rejects(
      resetUnwantedPersonalWorkspace(
        workspaceClient(queries),
        ZERO,
        SHARED,
        NETWORKS,
        unknown,
      ),
      /Job\(creatorCoworkerId\) to coworker/,
    );
    assert.deepEqual(queries, []);
  });

  it("reads the keys a personal workspace delete owns in Core's list", () => {
    assert.deepEqual(
      OWNED_KEYS.map(
        ([child, [column], parent]) => `${child}.${column}>${parent}`,
      ),
      [
        "Job.workspaceId>workspace",
        "credit_bucket.projectId>project",
        "Job.projectId>project",
        "Job.creatorSokoBotId>soko_bot",
        "soko_bot_usage.sokoBotId>soko_bot",
      ],
    );
  });

  it("rolls back only the savepoint when delete hits an FK", async () => {
    const queries = [];
    const client = workspaceClient(queries, {
      fail: (sql) => {
        if (sql === DELETE_WORKSPACE[0]) {
          throw new Error(
            'update or delete on table "workspace" violates foreign key constraint',
          );
        }
      },
    });

    const result = await resetUnwantedPersonalWorkspace(
      client,
      ZERO,
      SHARED,
      NETWORKS,
    );

    assert.equal(result.reset, false);
    // No bare ROLLBACK: the outer fixture transaction stays open.
    assert.deepEqual(queries, [
      "SAVEPOINT zero_workspace_reset",
      ...ZERO_READS,
      ...networkReads("mainnet"),
      ...networkReads("preprod"),
      DELETE_WORKSPACE,
      "ROLLBACK TO SAVEPOINT zero_workspace_reset",
    ]);
  });
});

describe("setFixturePreprodAccess", () => {
  const NEW_ID = "0190c000-0000-7000-8000-000000000001";
  const UPDATE = (
    table,
  ) => `UPDATE "shared"."${table}" SET "preprodEnabled" = $2
     WHERE id = $1 AND "preprodEnabled" = NOT $2
     RETURNING id`;

  /** The row holds `current`; the update finds it only when it differs. */
  function flagClient(queries, current) {
    return {
      async query(sql, values) {
        queries.push([sql, values]);
        if (sql.startsWith("UPDATE")) {
          return { rowCount: current === values[1] ? 0 : 1 };
        }
        return { rowCount: 1 };
      },
    };
  }

  for (const type of ["user", "organization"]) {
    for (const wanted of [true, false]) {
      it(`a ${type}'s Preprod flag changes with its change record (wanted ${wanted})`, async () => {
        const queries = [];

        const result = await setFixturePreprodAccess(
          flagClient(queries, !wanted),
          { type, id: "target-1" },
          wanted,
          "admin-1",
          SHARED,
          () => NEW_ID,
        );

        assert.equal(result.changed, true);
        assert.equal(queries.length, 2);
        assert.deepEqual(queries[0], [UPDATE(type), ["target-1", wanted]]);
        assert.equal(
          queries[1][0],
          `INSERT INTO "shared"."preprod_access_change"
         (id, "createdAt", "targetType", "targetId", enabled, "operatorId", reason)
       VALUES ($1, now(), $2, $3, $4, $5, $6)`,
        );
        assert.deepEqual(queries[1][1], [
          NEW_ID,
          type,
          "target-1",
          wanted,
          "admin-1",
          PREPROD_FIXTURE_REASON,
        ]);
      });

      it(`a ${type}'s flag that holds the wanted value writes no change record (wanted ${wanted})`, async () => {
        const queries = [];

        const result = await setFixturePreprodAccess(
          flagClient(queries, wanted),
          { type, id: "target-1" },
          wanted,
          "admin-1",
          SHARED,
          () => NEW_ID,
        );

        assert.equal(result.changed, false);
        assert.deepEqual(queries, [
          [UPDATE(type), ["target-1", wanted]],
          [`SELECT id FROM "shared"."${type}" WHERE id = $1`, ["target-1"]],
        ]);
        assert.equal(
          queries.some(([sql]) => sql.startsWith("INSERT")),
          false,
        );
      });
    }
  }

  it("throws when the row is gone", async () => {
    await assert.rejects(
      setFixturePreprodAccess(
        { query: async () => ({ rowCount: 0 }) },
        { type: "user", id: "gone" },
        true,
        "admin-1",
        SHARED,
        () => NEW_ID,
      ),
      /the user row gone is gone/,
    );
  });

  it("gives exactly one non-admin fixture Preprod access, and not the default browser fixture", () => {
    const wanting = AUTH_FIXTURES.filter(fixtureWantsPreprod);
    assert.deepEqual(
      wanting.map((fixture) => fixture.email),
      ["bob@sokosumi.test"],
    );
    assert.equal(
      wanting.some((fixture) => fixture.role === "admin"),
      false,
    );
  });
});

describe("seedAuthFixtures Preprod access", () => {
  function seedClient() {
    const { Client } = createRequire(
      new URL("../../../apps/core/package.json", import.meta.url),
    )("pg");
    const queries = [];
    vi.spyOn(Client.prototype, "connect").mockResolvedValue();
    vi.spyOn(Client.prototype, "end").mockResolvedValue();
    vi.spyOn(Client.prototype, "query").mockImplementation(
      async (sql, values) => {
        queries.push([sql, values]);
        if (sql.startsWith('SELECT id FROM "shared"."user" WHERE email'))
          return { rowCount: 1, rows: [{ id: values[0] }] };
        if (sql.startsWith('SELECT id FROM "shared"."organization" WHERE slug'))
          return { rowCount: 1, rows: [{ id: values[0] }] };
        if (sql.startsWith('SELECT id FROM "shared"."account"'))
          return { rowCount: 1, rows: [{ id: `account-${values[0]}` }] };
        if (sql.includes('"preprodEnabled"'))
          return { rowCount: 1, rows: [{ id: values[0] }] };
        return { rowCount: 0, rows: [] };
      },
    );
    for (const name of [
      "DATABASE_SCHEMA_SHARED",
      "DATABASE_SCHEMA_MAINNET",
      "DATABASE_SCHEMA_PREPROD",
    ])
      vi.stubEnv(name, "public");
    vi.stubEnv("NETWORK_PREPROD_ENABLED", "false");
    vi.stubEnv("DATABASE_URL_UNPOOLED", "postgresql://user@127.0.0.1/fixture");
    vi.stubEnv("CLOUD_AGENT_DB_SKIP_FIXTURES", "0");
    vi.spyOn(console, "log").mockImplementation(() => {});
    return queries;
  }

  it("records every non-admin fixture's user and Organization flag with the admin as operator, on the split layout whatever the shell names", async () => {
    const queries = seedClient();
    await seedAuthFixtures({ localOnly: true, force: true });
    const updates = queries.filter(([sql]) =>
      sql.includes('SET "preprodEnabled"'),
    );
    assert.deepEqual(
      updates.map(([, values]) => values),
      [
        ["alice@sokosumi.test", false],
        ["alice-fixture", false],
        ["bob@sokosumi.test", true],
        ["bob-fixture", true],
        ["zero@sokosumi.test", false],
      ],
    );
    const changes = queries.filter(([sql]) =>
      sql.startsWith('INSERT INTO "shared"."preprod_access_change"'),
    );
    assert.deepEqual(
      changes.map(([, values]) => values.slice(1)),
      [
        [
          "user",
          "alice@sokosumi.test",
          false,
          "admin@sokosumi.test",
          "Agent auth fixture",
        ],
        [
          "organization",
          "alice-fixture",
          false,
          "admin@sokosumi.test",
          "Agent auth fixture",
        ],
        [
          "user",
          "bob@sokosumi.test",
          true,
          "admin@sokosumi.test",
          "Agent auth fixture",
        ],
        [
          "organization",
          "bob-fixture",
          true,
          "admin@sokosumi.test",
          "Agent auth fixture",
        ],
        [
          "user",
          "zero@sokosumi.test",
          false,
          "admin@sokosumi.test",
          "Agent auth fixture",
        ],
      ],
    );
    assert.equal(queries.at(-1)[0], "COMMIT");
  });

  it("requires an admin fixture before writing anything", async () => {
    const queries = seedClient();
    const fixtures = AUTH_FIXTURES.splice(
      0,
      AUTH_FIXTURES.length,
      ...AUTH_FIXTURES.filter((fixture) => fixture.role !== "admin"),
    );
    try {
      await assert.rejects(
        seedAuthFixtures({ localOnly: true, force: true }),
        /no admin fixture/,
      );
      assert.deepEqual(queries, []);
    } finally {
      AUTH_FIXTURES.splice(0, AUTH_FIXTURES.length, ...fixtures);
    }
  });
});

describe("throwIfZeroWorkspaceResetFailed", () => {
  it("does nothing when every reset succeeded", () => {
    throwIfZeroWorkspaceResetFailed([]);
  });

  it("throws after other fixtures would have committed", () => {
    assert.throws(
      () => throwIfZeroWorkspaceResetFailed(["zero@sokosumi.test"]),
      /Auth fixtures committed, but personal workspace reset failed/,
    );
  });
});

describe("clearUnwantedOrganizationMemberships", () => {
  it("deletes memberships and clears selected-organization state", async () => {
    const queries = [];

    await clearUnwantedOrganizationMemberships(
      recordingClient(queries),
      { userId: "user-zero" },
      SHARED,
    );

    assert.deepEqual(queries, [
      ['DELETE FROM "shared"."member" WHERE "userId" = $1', ["user-zero"]],
      [
        'UPDATE "shared"."user" SET "preferredOrganizationId" = NULL WHERE id = $1',
        ["user-zero"],
      ],
      [
        'UPDATE "shared"."session" SET "activeOrganizationId" = NULL WHERE "userId" = $1',
        ["user-zero"],
      ],
    ]);
  });
});

/**
 * Neon config whose fetch answers from a queue of [status, body] pairs. An
 * Error in the queue is thrown, as fetch does on a network failure. An empty
 * queue answers 404, which no caller retries.
 */
function queuedNeon(responses) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({
      url: String(url),
      method: init.method ?? "GET",
      body: init.body,
    });
    const next = responses.shift() ?? [404, { message: "no queued reply" }];
    if (next instanceof Error) {
      throw next;
    }
    const [status, body] = next;
    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: String(status),
      text: async () => JSON.stringify(body),
      json: async () => body,
    };
  };
  return { config: { apiKey: "k", projectId: "proj", fetchImpl }, calls };
}

const PREVIEW_BRANCH = {
  id: "br-preview",
  name: "preview/feat/x",
  parent_id: "br-main",
  default: false,
  protected: false,
};
const NO_WAIT = { sleep: async () => {} };

const AGENT_PARENT = {
  id: "br-main",
  name: "main",
  default: true,
  protected: true,
};
const AGENT_BRANCH = {
  id: "br-agent",
  name: AGENT_BRANCH_NAME,
  parent_id: AGENT_PARENT.id,
  default: false,
  protected: false,
};

const AGENT_PENDING_BRANCH = {
  ...AGENT_BRANCH,
  name: `${AGENT_BRANCH_NAME}-stripe-pending`,
};
const AGENT_ENDPOINT = {
  branch_id: AGENT_BRANCH.id,
  type: "read_write",
  host: AGENT_HOST,
};

function agentProvisionReplies(branch, reused) {
  return [
    [200, { branches: [AGENT_PARENT] }],
    [200, { branches: reused ? [branch] : [] }],
    ...(reused
      ? []
      : [
          [200, { branches: [] }],
          [201, { branch }],
        ]),
    [200, { uri: AGENT_POOLED_URL }],
    [200, { uri: AGENT_URL }],
  ];
}

// The clear on a pending copy: owner lookup, branch, SQL, rename.
function agentClearReplies(branch) {
  return [
    [200, { endpoints: [AGENT_ENDPOINT] }],
    [200, { branch }],
    [200, { branch: AGENT_PARENT }],
    [200, { rows: [{ users: 2, organizations: 1, subscriptions: 3 }] }],
    [200, { branch: AGENT_BRANCH }],
  ];
}

describe("provisionAgentBranch", () => {
  for (const reused of [false, true]) {
    it(`returns verified URLs for a ${reused ? "reused" : "new"} agent branch`, async () => {
      const branch = reused ? AGENT_BRANCH : AGENT_PENDING_BRANCH;
      const { config, calls } = queuedNeon([
        ...agentProvisionReplies(branch, reused),
        [200, { endpoints: [AGENT_ENDPOINT] }],
        ...(reused
          ? [[200, { branch: AGENT_BRANCH }]]
          : agentClearReplies(AGENT_PENDING_BRANCH)),
      ]);

      assert.deepEqual(await provisionAgentBranch(config, AGENT_BRANCH_NAME), {
        branchId: AGENT_BRANCH.id,
        reused,
        urls: { databaseUrl: AGENT_POOLED_URL, databaseUrlUnpooled: AGENT_URL },
        databaseUrlUnpooledHost: AGENT_HOST,
      });
      const uriCalls = reused ? 2 : 4;
      assert.deepEqual(
        calls.slice(uriCalls, uriCalls + 2).map(({ url }) => {
          const query = new URL(url).searchParams;
          return [query.get("branch_id"), query.get("pooled")];
        }),
        [
          [AGENT_BRANCH.id, "true"],
          [AGENT_BRANCH.id, "false"],
        ],
      );
      assert.match(calls[uriCalls + 2].url, /\/branches\/br-agent\/endpoints$/);
      if (reused) {
        assert.equal(calls.at(-1).method, "PATCH");
        assert.ok(!calls.some(({ url }) => url.endsWith("/sql")));
      } else {
        assert.equal(
          JSON.parse(calls[3].body).branch.name,
          AGENT_PENDING_BRANCH.name,
        );
        assert.equal(calls.at(-2).url, `https://${AGENT_HOST}/sql`);
        assert.deepEqual(JSON.parse(calls.at(-1).body), {
          branch: { name: AGENT_BRANCH_NAME },
        });
      }
    });
  }

  it("clears a pending copy that an earlier provision left behind", async () => {
    const { config, calls } = queuedNeon([
      [200, { branches: [AGENT_PARENT] }],
      [200, { branches: [] }],
      [200, { branches: [AGENT_PENDING_BRANCH] }],
      [200, { uri: AGENT_POOLED_URL }],
      [200, { uri: AGENT_URL }],
      [200, { endpoints: [AGENT_ENDPOINT] }],
      ...agentClearReplies(AGENT_PENDING_BRANCH),
      [200, { branch: AGENT_BRANCH }],
    ]);

    assert.equal(
      (await provisionAgentBranch(config, AGENT_BRANCH_NAME)).reused,
      true,
    );
    assert.equal(calls.filter(({ url }) => url.endsWith("/sql")).length, 1);
    assert.ok(!calls.some(({ url }) => url.endsWith("/branches")));
  });

  it("refuses a run id whose branch would look like another run's pending copy", async () => {
    // Run `foo` leaves `cloud-agent-foo-stripe-pending`; run
    // `foo-stripe-pending` must not reuse it as its own cleared branch.
    const { config, calls } = queuedNeon([
      [200, { branches: [AGENT_PARENT] }],
      [200, { branches: [AGENT_PENDING_BRANCH] }],
    ]);
    await assert.rejects(
      () => provisionAgentBranch(config, AGENT_PENDING_BRANCH.name),
      /ends like a pending copy/,
    );
    assert.equal(calls.length, 0);
  });

  it("keeps the pending name when clearing fails, so the next run clears again", async () => {
    const { config, calls } = queuedNeon([
      ...agentProvisionReplies(AGENT_PENDING_BRANCH, false),
      [200, { endpoints: [AGENT_ENDPOINT] }],
      ...agentClearReplies(AGENT_PENDING_BRANCH).slice(0, 3),
      [500, { message: "boom" }],
    ]);

    await assert.rejects(
      () => provisionAgentBranch(config, AGENT_BRANCH_NAME),
      /Clearing Stripe ids failed \(HTTP 500\)/,
    );
    assert.ok(!calls.some(({ method }) => method === "PATCH"));
  });

  for (const [label, branch, reason] of [
    ["default", { ...AGENT_BRANCH, default: true }, /default or protected/],
    ["protected", { ...AGENT_BRANCH, protected: true }, /default or protected/],
    [
      "wrong parent",
      { ...AGENT_BRANCH, parent_id: "br-other" },
      /unexpected parent.*pnpm db:down followed by pnpm db:up/,
    ],
  ]) {
    it(`refuses to reuse a branch with ${label} metadata before returning URLs for migrations`, async () => {
      const { config, calls } = queuedNeon(agentProvisionReplies(branch, true));
      await assert.rejects(
        () => provisionAgentBranch(config, AGENT_BRANCH_NAME),
        reason,
      );
      assert.equal(calls.length, 4);
      assert.ok(calls.every(({ method }) => method === "GET"));
    });
  }

  for (const protectedBranch of [false, true]) {
    it(`preserves the URI error and ${protectedBranch ? "keeps a protected branch" : "deletes the new orphan"}`, async () => {
      const uriError = new Error("connection URI unavailable");
      const branch = { ...AGENT_PENDING_BRANCH, protected: protectedBranch };
      const { config, calls } = queuedNeon([
        ...agentProvisionReplies(branch, false).slice(0, 4),
        uriError,
        [200, { uri: AGENT_URL }],
        [200, {}],
      ]);

      await assert.rejects(
        () => provisionAgentBranch(config, AGENT_BRANCH_NAME),
        (error) => error === uriError,
      );
      assert.deepEqual(
        calls
          .filter(({ method }) => method === "DELETE")
          .map(({ url }) => new URL(url).pathname),
        protectedBranch ? [] : ["/api/v2/projects/proj/branches/br-agent"],
      );
    });
  }

  it("refuses a wrongly named branch during the reuse verification", () => {
    // findBranchByName already filters by exact name, so exercise this at the guard.
    assert.throws(
      () =>
        assertAgentBranchSafety(
          { ...AGENT_BRANCH, name: "main" },
          AGENT_BRANCH_NAME,
          AGENT_PARENT.id,
        ),
      /not the expected cloud-agent branch/,
    );
  });

  it("refuses URLs that agree with each other and target another branch", async () => {
    const { config, calls } = queuedNeon([
      ...agentProvisionReplies(AGENT_BRANCH, true),
      [
        200,
        {
          endpoints: [
            {
              branch_id: AGENT_BRANCH.id,
              type: "read_write",
              host: "ep-other.us-east-1.aws.neon.tech",
            },
          ],
        },
      ],
    ]);
    await assert.rejects(
      () => provisionAgentBranch(config, AGENT_BRANCH_NAME),
      /DATABASE_URL_UNPOOLED does not match the read-write endpoint of Neon branch "cloud-agent-/,
    );
    assert.ok(calls.every(({ method }) => method === "GET"));
  });
});

describe("findBranchByName", () => {
  it("searches by name and returns only the exact match", async () => {
    const { config, calls } = queuedNeon([
      [200, { branches: [{ name: "preview/feat/x-2" }, PREVIEW_BRANCH] }],
    ]);
    assert.deepEqual(
      await findBranchByName(config, "preview/feat/x"),
      PREVIEW_BRANCH,
    );
    assert.equal(
      calls[0].url,
      "https://console.neon.tech/api/v2/projects/proj/branches?limit=10000&search=preview%2Ffeat%2Fx",
    );
  });
});

describe("resolveParentBranch", () => {
  it("lists every branch without a search", async () => {
    const main = { id: "br-main", name: "main", default: true };
    const { config, calls } = queuedNeon([[200, { branches: [main] }]]);
    assert.deepEqual(await resolveParentBranch(config, () => false), main);
    assert.equal(
      calls[0].url,
      "https://console.neon.tech/api/v2/projects/proj/branches?limit=10000",
    );
  });
});

describe("resolveParentBranch with NEON_PARENT_BRANCH", () => {
  const main = { id: "br-main", name: "main", default: true };
  const prod = { id: "br-prod", name: "production" };

  it("marks an explicit NEON_PARENT_BRANCH", () => {
    const config = readNeonConfig({
      NEON_API_KEY: "k",
      NEON_PROJECT_ID: "proj",
      NEON_PARENT_BRANCH: " production ",
    });
    assert.equal(config.parentBranchName, "production");
    assert.equal(config.parentBranchExplicit, true);
  });

  it("refuses a set name that does not exist and creates no branch", async () => {
    const { config, calls } = queuedNeon([[200, { branches: [main, prod] }]]);
    await assert.rejects(
      () =>
        resolveParentBranch(
          {
            ...config,
            parentBranchName: "prodction",
            parentBranchExplicit: true,
          },
          () => false,
        ),
      /parent branch "prodction" not found/,
    );
    assert.ok(!calls.some(({ method }) => method === "POST"));
  });

  it("falls back to the default branch when unset", async () => {
    const trunk = { id: "br-trunk", name: "trunk", default: true };
    const { config: neon } = queuedNeon([[200, { branches: [prod, trunk] }]]);
    const config = readNeonConfig({
      NEON_API_KEY: "k",
      NEON_PROJECT_ID: "proj",
    });
    assert.equal(config.parentBranchExplicit, false);
    assert.deepEqual(
      await resolveParentBranch(
        { ...config, fetchImpl: neon.fetchImpl },
        () => false,
      ),
      trunk,
    );
  });

  for (const [label, value] of [
    ["blank", ""],
    ["whitespace", " \t "],
  ]) {
    it(`refuses a set but ${label} name before any Neon call`, async () => {
      const trunk = { id: "br-trunk", name: "trunk", default: true };
      const { config: neon, calls } = queuedNeon([
        [200, { branches: [prod, trunk] }],
      ]);
      const config = readNeonConfig({
        NEON_API_KEY: "k",
        NEON_PROJECT_ID: "proj",
        NEON_PARENT_BRANCH: value,
      });
      assert.equal(config.parentBranchExplicit, true);
      await assert.rejects(
        () =>
          resolveParentBranch(
            { ...config, fetchImpl: neon.fetchImpl },
            () => false,
          ),
        /NEON_PARENT_BRANCH is set but blank/,
      );
      assert.equal(calls.length, 0);
    });
  }

  it("returns a set name that exists", async () => {
    const { config } = queuedNeon([[200, { branches: [main, prod] }]]);
    assert.deepEqual(
      await resolveParentBranch(
        {
          ...config,
          parentBranchName: "production",
          parentBranchExplicit: true,
        },
        () => false,
      ),
      prod,
    );
  });

  it("still refuses an agent-named parent", async () => {
    const agent = { id: "br-a", name: "cloud-agent-bc-1" };
    const { config } = queuedNeon([[200, { branches: [main, agent] }]]);
    await assert.rejects(
      () =>
        resolveParentBranch(
          {
            ...config,
            parentBranchName: agent.name,
            parentBranchExplicit: true,
          },
          (name) => name.startsWith("cloud-agent-"),
        ),
      /Refusing to use agent branch/,
    );
  });
});

describe("assertPreviewBranchResettable", () => {
  it("refuses non-preview, protected, default, and parentless branches", () => {
    for (const [branch, pattern] of [
      [{ ...PREVIEW_BRANCH, name: "main" }, /non-preview branch "main"/],
      [{ ...PREVIEW_BRANCH, name: "cloud-agent-bc-1" }, /non-preview/],
      [{ ...PREVIEW_BRANCH, protected: true }, /protected\/default/],
      [{ ...PREVIEW_BRANCH, default: true }, /protected\/default/],
      [{ ...PREVIEW_BRANCH, parent_id: undefined }, /no parent/],
    ]) {
      assert.throws(() => assertPreviewBranchResettable(branch), pattern);
    }
    assert.doesNotThrow(() => assertPreviewBranchResettable(PREVIEW_BRANCH));
  });
});

describe("retryWhileLocked", () => {
  it("retries 423 Locked with doubling delays", async () => {
    const delays = [];
    const { config, calls } = queuedNeon([
      ...Array.from({ length: 4 }, () => [423, { message: "locked" }]),
      [200, { operations: [] }],
    ]);
    await retryWhileLocked(() => deleteBranch(config, "br-preview"), {
      sleep: async (ms) => {
        delays.push(ms);
      },
    });
    assert.equal(calls.length, 5);
    assert.deepEqual(delays, [100, 200, 400, 800]);
  });

  it("gives up after five attempts and never retries other errors", async () => {
    const locked = queuedNeon(
      Array.from({ length: 6 }, () => [423, { message: "locked" }]),
    );
    await assert.rejects(
      () =>
        retryWhileLocked(
          () => deleteBranch(locked.config, "br-preview"),
          NO_WAIT,
        ),
      /failed \(423\): locked/,
    );
    assert.equal(locked.calls.length, 5);

    const conflict = queuedNeon([[409, { message: "has children" }]]);
    await assert.rejects(
      () =>
        retryWhileLocked(
          () => deleteBranch(conflict.config, "br-preview"),
          NO_WAIT,
        ),
      /failed \(409\): has children/,
    );
    assert.equal(conflict.calls.length, 1);
  });
});

describe("waitForOperations", () => {
  it("polls each operation until it finishes or is skipped", async () => {
    const { config, calls } = queuedNeon([
      [200, { operation: { id: "op-1", status: "running" } }],
      [200, { operation: { id: "op-1", status: "finished" } }],
      [200, { operation: { id: "op-2", status: "skipped" } }],
    ]);
    await waitForOperations(
      config,
      [
        { id: "op-1", status: "scheduling" },
        { id: "op-2", status: "running" },
      ],
      NO_WAIT,
    );
    assert.deepEqual(
      calls.map((call) => call.url.split("/api/v2")[1]),
      [
        "/projects/proj/operations/op-1",
        "/projects/proj/operations/op-1",
        "/projects/proj/operations/op-2",
      ],
    );
  });

  it("does not poll an operation that already finished", async () => {
    const { config, calls } = queuedNeon([]);
    await waitForOperations(
      config,
      [{ id: "op-1", status: "finished" }],
      NO_WAIT,
    );
    assert.deepEqual(calls, []);
  });

  it("throws when an operation ends failed, error, or cancelled", async () => {
    for (const status of ["failed", "error", "cancelled"]) {
      const { config } = queuedNeon([
        [200, { operation: { id: "op-1", status } }],
      ]);
      await assert.rejects(
        () =>
          waitForOperations(
            config,
            [{ id: "op-1", status: "running" }],
            NO_WAIT,
          ),
        new RegExp(`op-1 ended ${status}$`),
      );
    }
  });

  it("polls again after a network error, a rate limit, or a server error", async () => {
    const { config, calls } = queuedNeon([
      new TypeError("fetch failed"),
      [429, { message: "slow down" }],
      [500, { message: "internal" }],
      [503, { message: "unavailable" }],
      [200, { operation: { id: "op-1", status: "finished" } }],
    ]);
    await waitForOperations(
      config,
      [{ id: "op-1", status: "running" }],
      NO_WAIT,
    );
    assert.equal(calls.length, 5);
  });

  it("stops at once on a client error", async () => {
    const { config, calls } = queuedNeon([
      [401, { message: "bad key" }],
      [200, { operation: { id: "op-1", status: "finished" } }],
    ]);
    await assert.rejects(
      () =>
        waitForOperations(config, [{ id: "op-1", status: "running" }], NO_WAIT),
      /failed \(401\): bad key/,
    );
    assert.equal(calls.length, 1);
  });

  it("throws when the deadline passes first", async () => {
    let clock = 0;
    const { config } = queuedNeon(
      Array.from({ length: 3 }, () => [
        200,
        { operation: { id: "op-1", status: "running" } },
      ]),
    );
    await assert.rejects(
      () =>
        waitForOperations(config, [{ id: "op-1", status: "running" }], {
          sleep: async (ms) => {
            clock += ms;
          },
          now: () => clock,
          intervalMs: 5,
          timeoutMs: 10,
        }),
      /op-1 did not finish \(last status: running\)/,
    );
  });

  it("gives all operations one shared deadline", async () => {
    let clock = 0;
    const running = [200, { operation: { id: "op-2", status: "running" } }];
    const { config } = queuedNeon([
      [200, { operation: { id: "op-1", status: "finished" } }],
      running,
      running,
      running,
    ]);
    await assert.rejects(
      () =>
        waitForOperations(
          config,
          [
            { id: "op-1", status: "running" },
            { id: "op-2", status: "running" },
          ],
          {
            sleep: async (ms) => {
              clock += ms;
            },
            now: () => clock,
            intervalMs: 5,
            timeoutMs: 10,
          },
        ),
      /op-2 did not finish/,
    );
    assert.equal(clock, 10);
  });

  it("polls a later operation once before the deadline fails it", async () => {
    let clock = 0;
    const { config, calls } = queuedNeon([
      [200, { operation: { id: "op-1", status: "running" } }],
      [200, { operation: { id: "op-1", status: "finished" } }],
      [200, { operation: { id: "op-2", status: "finished" } }],
    ]);
    await waitForOperations(
      config,
      [
        { id: "op-1", status: "running" },
        { id: "op-2", status: "running" },
      ],
      {
        sleep: async (ms) => {
          clock += ms;
        },
        now: () => clock,
        intervalMs: 5,
        timeoutMs: 10,
      },
    );
    assert.deepEqual(
      calls.map((call) => call.url.split("/operations/")[1]),
      ["op-1", "op-1", "op-2"],
    );
  });

  it("waits 5 minutes by default", async () => {
    let clock = 0;
    const { config } = queuedNeon(
      Array.from({ length: 60 }, () => [
        200,
        { operation: { id: "op-1", status: "running" } },
      ]),
    );
    await assert.rejects(
      () =>
        waitForOperations(config, [{ id: "op-1", status: "running" }], {
          sleep: async (ms) => {
            clock += ms;
          },
          now: () => clock,
        }),
      /op-1 did not finish \(last status: running\)/,
    );
    assert.equal(clock, 5 * 60 * 1000);
  });

  it("names the last poll's failure when the deadline passes", async () => {
    const running = [200, { operation: { id: "op-1", status: "running" } }];
    for (const [replies, last] of [
      [
        [running, new TypeError("fetch failed")],
        "last poll failed: fetch failed",
      ],
      // Without the request path, which names the project.
      [
        [running, [503, { message: "unavailable" }]],
        "last poll failed: Neon answered 503: unavailable",
      ],
      [[new TypeError("fetch failed"), running], "last status: running"],
    ]) {
      let clock = 0;
      const { config } = queuedNeon(replies);
      await assert.rejects(
        () =>
          waitForOperations(config, [{ id: "op-1", status: "running" }], {
            sleep: async (ms) => {
              clock += ms;
            },
            now: () => clock,
            intervalMs: 5,
            timeoutMs: 10,
          }),
        { message: `Neon operation op-1 did not finish (${last})` },
      );
    }
  });
});

describe("teardown args", () => {
  it("reads AGENT_ID from the environment", () => {
    const opts = parseArgs(["--from-agent-id-env"], {
      AGENT_ID: "bc-11111111-1111-1111-1111-111111111111",
    });
    assert.deepEqual(opts.agentIds, [
      "bc-11111111-1111-1111-1111-111111111111",
    ]);
    assert.equal(opts.fromWorkflowRun, false);
  });

  it("flags a workflow_run lookup without taking a shell argument", () => {
    const opts = parseArgs(["--from-workflow-run"]);
    assert.equal(opts.fromWorkflowRun, true);
    assert.equal(opts.fromText, null);
  });
});

describe("sameRepoPullRequestBodies", () => {
  const agentId = "bc-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const repo = "masumi-network/sokosumi";

  it("keeps same-repo bodies and skips forks", async () => {
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(String(url));
      if (url.endsWith("/actions/runs/99")) {
        return {
          ok: true,
          json: async () => ({ pull_requests: [{ number: 1 }, { number: 2 }] }),
        };
      }
      if (url.endsWith("/pulls/1")) {
        return {
          ok: true,
          json: async () => ({
            body: `https://cursor.com/agents/${agentId}`,
            head: { repo: { full_name: repo } },
          }),
        };
      }
      if (url.endsWith("/pulls/2")) {
        return {
          ok: true,
          json: async () => ({
            body: `https://cursor.com/agents/bc-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb`,
            head: { repo: { full_name: "evil/fork" } },
          }),
        };
      }
      throw new Error(`unexpected ${url}`);
    };

    const bodies = await sameRepoPullRequestBodies({
      token: "tok",
      repo,
      runId: "99",
      fetchImpl,
    });
    assert.deepEqual(bodies, [`https://cursor.com/agents/${agentId}`]);
    assert.equal(calls.length, 3);
  });

  it("falls back to commit-associated pulls when the run lists none", async () => {
    const fetchImpl = async (url) => {
      if (url.endsWith("/actions/runs/7")) {
        return { ok: true, json: async () => ({ pull_requests: [] }) };
      }
      if (url.endsWith("/commits/abc123/pulls")) {
        return { ok: true, json: async () => [{ number: 3 }] };
      }
      if (url.endsWith("/pulls/3")) {
        return {
          ok: true,
          json: async () => ({
            body: "Cloud-Agent-Run: bc-cccccccc-cccc-cccc-cccc-cccccccccccc",
            head: { sha: "abc123", repo: { full_name: repo } },
          }),
        };
      }
      throw new Error(`unexpected ${url}`);
    };

    const bodies = await sameRepoPullRequestBodies({
      token: "tok",
      repo,
      runId: "7",
      headSha: "abc123",
      fetchImpl,
    });
    assert.deepEqual(bodies, [
      "Cloud-Agent-Run: bc-cccccccc-cccc-cccc-cccc-cccccccccccc",
    ]);
  });

  it("resolves an unmerged close from display_title bound to the head SHA", async () => {
    // Real GitHub: closed runs list no pulls, and commits/{sha}/pulls omits
    // PRs closed without merging. Only the signal run-name identifies the PR.
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(String(url));
      if (url.endsWith("/actions/runs/7")) {
        return {
          ok: true,
          json: async () => ({ display_title: "5", pull_requests: [] }),
        };
      }
      if (url.endsWith("/pulls/5")) {
        return {
          ok: true,
          json: async () => ({
            body: `https://cursor.com/agents/${agentId}`,
            head: { sha: "abc123", repo: { full_name: repo } },
          }),
        };
      }
      throw new Error(`unexpected ${url}`);
    };

    const bodies = await sameRepoPullRequestBodies({
      token: "tok",
      repo,
      runId: "7",
      headSha: "abc123",
      fetchImpl,
    });
    assert.deepEqual(bodies, [`https://cursor.com/agents/${agentId}`]);
    assert.equal(calls.length, 2);
  });

  it("skips a display_title PR whose head is not the run head SHA", async () => {
    const fetchImpl = async (url) => {
      if (url.endsWith("/actions/runs/7")) {
        return {
          ok: true,
          json: async () => ({ display_title: "5", pull_requests: [] }),
        };
      }
      if (url.endsWith("/pulls/5")) {
        return {
          ok: true,
          json: async () => ({
            body: `https://cursor.com/agents/${agentId}`,
            head: { sha: "def456", repo: { full_name: repo } },
          }),
        };
      }
      throw new Error(`unexpected ${url}`);
    };

    const bodies = await sameRepoPullRequestBodies({
      token: "tok",
      repo,
      runId: "7",
      headSha: "abc123",
      fetchImpl,
    });
    assert.deepEqual(bodies, []);
  });
});

describe("agent database migration placement", () => {
  const parentHost = "ep-parent.c-5.us-east-2.aws.neon.tech";
  const sourcePath = "packages/database/network-migrations/source.json";
  const envFiles = [
    ".agent-db/db.env",
    "apps/core/.env",
    "apps/web/.env",
    "packages/database/.env",
  ];
  const refusal =
    "this Neon branch is a copy of production after the Network switch, and this checkout is older than the switch. Merge origin/main once the switch has merged, then run pnpm db:down --force and pnpm db:up. Until then, use the local database.";
  const unplacedRefusal =
    "this Neon branch is a copy from before the Network switch. For an agent database run pnpm db:down --force, then pnpm db:up.";
  // A password no argument list may carry: URLs reach children only through their environment.
  const marker = "argv-marker-password-5c1e";
  const directUrl = AGENT_URL.replace("u:p@", `u:${marker}@`);
  const pooledUrl = AGENT_POOLED_URL.replace("u:p@", `u:${marker}@`);

  async function provision(
    t,
    {
      placed = true,
      source = true,
      skip = false,
      apps = true,
      sourceError,
      parentError,
      generationStatus = 0,
      migrationStatus = 0,
    } = {},
  ) {
    const repoRoot = await mkdtemp(path.join(tmpdir(), "agent-placement-"));
    await mkdir(path.join(repoRoot, "packages/database"), { recursive: true });
    // CI's preview-resources.test.ts pins this helper to database admission.
    const expectedDigest = previewParentDigest(parentHost);
    const exitCode = process.exitCode;
    t.onTestFinished(async () => {
      process.exitCode = exitCode;
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      syncBuiltinESMExports();
      await rm(repoRoot, { recursive: true, force: true });
    });
    if (apps) {
      for (const file of envFiles.slice(1, 3)) {
        await mkdir(path.dirname(path.join(repoRoot, file)), {
          recursive: true,
        });
        await writeFile(
          path.join(repoRoot, file),
          "EXISTING=kept\nDATABASE_URL=old\n",
        );
      }
    }
    if (source) {
      await mkdir(path.dirname(path.join(repoRoot, sourcePath)), {
        recursive: true,
      });
      await writeFile(path.join(repoRoot, sourcePath), "{}");
    }
    for (const [name, value] of Object.entries({
      CLOUD_AGENT_DB_FORCE: "1",
      CLOUD_AGENT_RUN_ID: AGENT_BRANCH_NAME.slice("cloud-agent-".length),
      CURSOR_AGENT: "0",
      NEON_API_KEY: "synthetic-key",
      NEON_PROJECT_ID: "proj",
      NEON_PARENT_BRANCH: "main",
      CLOUD_AGENT_DB_SKIP_MIGRATE: skip ? "1" : "0",
      CLOUD_AGENT_DB_SKIP_FIXTURES: "1",
      AGENT_ENV_CANARY: "synthetic-canary",
      VERCEL_TOKEN: "synthetic-token",
      PGOPTIONS: "synthetic-option",
    }))
      vi.stubEnv(name, value);
    const errors = [];
    vi.spyOn(console, "error").mockImplementation((line) => errors.push(line));
    vi.spyOn(console, "log").mockImplementation(() => {});
    let placementRead = false;
    let parentRead = false;
    let migrated = false;
    vi.stubGlobal("fetch", async (input, init = {}) => {
      const url = new URL(input);
      let body;
      if (url.pathname === "/sql") {
        assert.equal(init.headers["Neon-Connection-String"], directUrl);
        placementRead = true;
        if (placed instanceof Error) throw placed;
        body = { rows: [{ placed }] };
      } else if (url.pathname.endsWith("/branches/br-main/endpoints")) {
        assert.equal(placed, true, "unplaced branches need no parent endpoint");
        assert.equal(placementRead, true);
        parentRead = true;
        if (parentError) throw parentError;
        body = {
          endpoints: [
            { branch_id: "br-main", type: "read_write", host: parentHost },
          ],
        };
      } else if (url.pathname.endsWith("/branches/br-agent/endpoints")) {
        body = {
          endpoints: [
            { branch_id: "br-agent", type: "read_write", host: AGENT_HOST },
          ],
        };
      } else if (url.pathname.endsWith("/branches/br-agent")) {
        assert.equal(init.method, "PATCH");
        body = { branch: AGENT_BRANCH };
      } else if (url.pathname.endsWith("/branches")) {
        body = { branches: [AGENT_PARENT, AGENT_BRANCH] };
      } else if (url.pathname.endsWith("/connection_uri")) {
        body = {
          uri:
            url.searchParams.get("pooled") === "true" ? pooledUrl : directUrl,
        };
      } else {
        throw new Error(`Unexpected local fake route: ${url.pathname}`);
      }
      return Response.json(body);
    });
    const argumentLists = [];
    for (const name of [
      "exec",
      "execFile",
      "execFileSync",
      "execSync",
      "fork",
      "spawn",
    ])
      vi.spyOn(childProcess, name).mockImplementation((...call) => {
        argumentLists.push(call.slice(0, 2));
        throw new Error(`provision runs no ${name}`);
      });
    vi.spyOn(childProcess, "spawnSync").mockImplementation(
      (command, args, options) => {
        argumentLists.push([command, args]);
        assert.equal(skip, false, "skipped migrations spawn nothing");
        assert.equal(placementRead, true, "placement is known before spawning");
        assert.equal(command, "pnpm");
        assert.equal(placed, true, "an unplaced branch spawns nothing");
        if (args[0] === "prisma:generate") {
          assert.deepEqual(args, ["prisma:generate"]);
          assert.equal(options.cwd, repoRoot);
          assert.deepEqual(options.env, { PATH: process.env.PATH });
          return { status: generationStatus };
        }
        const expectedOptions = {
          cwd: repoRoot,
          env: {
            DATABASE_URL: pooledUrl,
            DATABASE_URL_UNPOOLED: directUrl,
            DATABASE_SCHEMA_SHARED: "shared",
            DATABASE_SCHEMA_MAINNET: "mainnet",
            DATABASE_SCHEMA_PREPROD: "preprod",
            NETWORK_PREPROD_ENABLED: "false",
            NETWORK_PREVIEW_PARENT_DIGEST: expectedDigest,
            PATH: process.env.PATH,
          },
          stdio: "inherit",
          shell: false,
        };
        assert.deepEqual(
          Object.keys(options.env).sort(),
          Object.keys(expectedOptions.env).sort(),
        );
        assert.deepEqual(options, expectedOptions);
        assert.notEqual(
          options.env.NETWORK_PREVIEW_PARENT_DIGEST,
          previewParentDigest(AGENT_HOST),
        );
        assert.deepEqual(args, [
          "exec",
          "tsx",
          "packages/database/scripts/network-deploy/migrate-deploy-network.ts",
        ]);
        assert.equal(parentRead, true);
        migrated = true;
        return { status: migrationStatus };
      },
    );
    syncBuiltinESMExports();
    vi.resetModules();
    const resolve = path.resolve;
    const resolveSpy = vi
      .spyOn(path, "resolve")
      .mockImplementation((...parts) =>
        parts.length === 2 &&
        parts[0] === path.join(process.cwd(), "scripts/agent-db") &&
        parts[1] === "../.."
          ? repoRoot
          : resolve(...parts),
      );
    const { main } = await import("../provision.mjs");
    resolveSpy.mockRestore();
    if (sourceError) {
      const fs = await import("node:fs/promises");
      vi.spyOn(fs.default, "access").mockRejectedValue(sourceError);
      syncBuiltinESMExports();
    }
    await main();
    const files = {};
    for (const file of envFiles) {
      const contents = await readFile(path.join(repoRoot, file), "utf8").catch(
        (error) => {
          if (error.code !== "ENOENT") throw error;
          return null;
        },
      );
      files[file] = contents;
      // A provision that succeeds writes the split names; a refused one writes nothing (checked by its case).
      if (contents !== null && errors.length === 0) {
        for (const [key, name] of Object.entries(SPLIT_LAYOUT))
          assert.match(contents, new RegExp(`^${key}=${name}$`, "m"));
        assert.doesNotMatch(
          contents,
          /NETWORK_PREPROD_ENABLED|NETWORK_PREVIEW_PARENT_DIGEST/,
        );
      }
    }
    for (const call of argumentLists)
      assert.doesNotMatch(JSON.stringify(call), new RegExp(marker));
    return { repoRoot, files, errors, migrated, argumentLists };
  }

  {
    for (const apps of [false, true]) {
      it(`placed branch uses its migration entry and writes the split schema names into the provision env files with ${apps ? "existing" : "absent"} app env files`, async (t) => {
        const result = await provision(t, { apps });
        assert.deepEqual(result.errors, []);
        assert.equal(result.migrated, true);
        assert.equal(result.argumentLists.length, 2);
        assert.deepEqual(result.argumentLists[0], [
          "pnpm",
          ["prisma:generate"],
        ]);
        const expected = await mkdtemp(
          path.join(tmpdir(), "agent-env-expected-"),
        );
        t.onTestFinished(() => rm(expected, { recursive: true, force: true }));
        await mkdir(path.join(expected, "packages/database"), {
          recursive: true,
        });
        if (apps) {
          for (const file of envFiles.slice(1, 3)) {
            await mkdir(path.dirname(path.join(expected, file)), {
              recursive: true,
            });
            await writeFile(
              path.join(expected, file),
              "EXISTING=kept\nDATABASE_URL=old\n",
            );
          }
        }
        const { patchAppEnvFiles } = await import("../apply-env.mjs");
        const urls = {
          databaseUrl: pooledUrl,
          databaseUrlUnpooled: directUrl,
        };
        await writeEnvFile(expected, urls);
        await patchAppEnvFiles(expected, urls);
        for (const [file, contents] of Object.entries(result.files)) {
          assert.equal(
            contents,
            await readFile(path.join(expected, file), "utf8").catch(() => null),
          );
        }
      });
    }
    it("skip-migrate spawns nothing on a placed branch and still writes the split schema names", async (t) => {
      const result = await provision(t, { skip: true });
      assert.deepEqual(result.errors, []);
      assert.equal(result.migrated, false);
      assert.ok(result.files[".agent-db/db.env"]);
    });
  }

  for (const [label, options, expected] of [
    ["unplaced branch", { placed: false }, unplacedRefusal],
    [
      "unplaced branch with skip-migrate",
      { placed: false, skip: true },
      unplacedRefusal,
    ],
    ["missing source", { placed: true, source: false }, refusal],
    [
      "placement read failure",
      { placed: new Error("local read failure") },
      "Placement read failed",
    ],
    [
      "malformed placement",
      { placed: "true" },
      "Placement read returned an unexpected response",
    ],
    [
      "source read failure",
      {
        placed: true,
        sourceError: Object.assign(new Error("source unreadable"), {
          code: "EACCES",
        }),
      },
      "source unreadable",
    ],
    [
      "parent lookup failure",
      { placed: true, parentError: new Error("parent unavailable") },
      "parent unavailable",
    ],
  ]) {
    it(`${label} fails before spawning or writing provision files`, async (t) => {
      const result = await provision(t, options);
      assert.deepEqual(result.errors, [`[agent-db] error: ${expected}`]);
      assert.equal(result.migrated, false);
      assert.deepEqual(result.argumentLists, []);
      for (const contents of Object.values(result.files))
        assert.doesNotMatch(contents ?? "", /DATABASE_SCHEMA_|argv-marker/);
      assert.equal(result.files[".agent-db/db.env"], null);
      assert.equal(process.exitCode, 1);
    });
  }

  it("stops before guarded deploy if Prisma client generation fails", async (t) => {
    const result = await provision(t, { generationStatus: 1 });
    assert.deepEqual(result.errors, [
      "[agent-db] error: prisma:generate exited with code 1",
    ]);
    assert.deepEqual(result.argumentLists, [["pnpm", ["prisma:generate"]]]);
    assert.equal(process.exitCode, 1);
  });

  it("guarded migration failure fails the provision", async (t) => {
    const result = await provision(t, { placed: true, migrationStatus: 2 });
    assert.deepEqual(result.errors, [
      "[agent-db] error: the guarded deploy (prisma:deploy:network) exited with code 2",
    ]);
    assert.equal(process.exitCode, 1);
  });
});
