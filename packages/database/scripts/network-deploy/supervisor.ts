import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import type { Client } from "pg";
import { migrateDeployWithRetry } from "../../src/helpers/migrate-deploy-retry.js";
import { RehearsalError } from "../network-rehearsal/catalog.js";
import {
  admitDestination,
  type Destination,
} from "../network-rehearsal/destination.js";
import { lockSchemas, membership } from "../network-rehearsal/placement.js";
import {
  holdSchemas,
  preprodPaused,
  withPlacement,
} from "../network-rehearsal/placement-session.js";
import {
  type Bindings,
  checkpoint,
  type RecordState,
  readPlacement,
  reseal,
  stepEnd,
} from "../network-rehearsal/record.js";
import {
  type DeployArtifact,
  type Role,
  releaseArtifact,
  roles,
  verifyArtifact,
} from "./artifact.js";
import { childEnvironment, runDeployChild } from "./child.js";
import { inspectLedger } from "./ledger.js";

type Options = {
  env?: NodeJS.ProcessEnv;
  listeners?: readonly string[];
  artifact?: DeployArtifact | null;
  timeoutMs?: number;
  child?: typeof runDeployChild;
  delaysMs?: readonly number[];
  wait?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
};

async function transaction<T>(
  db: Client,
  work: () => Promise<T>,
  commit: (value: T) => boolean = () => false,
) {
  await db.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  let value: T;
  try {
    await db.query("SET LOCAL row_security = off");
    value = await work();
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
  await db.query(commit(value) ? "COMMIT" : "ROLLBACK");
  return value;
}

async function resetActive(db: Client, bindings: Bindings) {
  // The pause reader pins the shared namespace, membership, relation and both text columns until transaction end.
  await preprodPaused(db, bindings);
  const { rows } = await db.query<{ active: boolean }>(
    `SELECT EXISTS (SELECT FROM ONLY shared.sync_metadata
      WHERE key OPERATOR(pg_catalog.=) 'network-reset:preprod'::pg_catalog.text) AS active`,
  );
  return rows[0].active;
}

const earlierSchemas = ["public", "shared", "mainnet"] as const;

async function supervise(
  db: Client,
  initial: RecordState,
  destination: Destination,
  artifact: DeployArtifact,
  runId: string,
  options: Options,
  summary: Map<Role, string>,
) {
  if (initial.state !== "ready" || initial.record.checkpoint) {
    if (
      initial.state === "step" ||
      ("record" in initial && initial.record.checkpoint)
    )
      summary.set("shared", "refused reconcile");
    else summary.set("shared", "refused placement");
    return 2;
  }
  let latest = initial.record;
  let childRan = false;
  for (const role of roles) {
    const step = { destination, runId, role };
    const history = artifact.roles[role].migrations;
    const inspect = (record: typeof latest) =>
      inspectLedger(db, record, role, history);
    const matching = (record: typeof latest) =>
      record.checkpoint?.role === role && record.checkpoint.runId === runId;
    let foreign = 0;
    const status = (value: string) =>
      summary.set(
        role,
        value + (foreign ? ` rolled-back-foreign=${foreign}` : ""),
      );
    const fail = async (mayDefer: boolean) => {
      if (role === "preprod" && mayDefer) {
        const paused = await transaction(db, async () => {
          // A placement refusal names the first difference. Verify every earlier schema before a scoped promotion.
          await lockSchemas(db, latest.bindings.namespaces, earlierSchemas);
          const hashes = await membership(db, latest.bindings.namespaces);
          return (
            earlierSchemas.every(
              (s) => hashes[s] === latest.bindings.membership[s],
            ) && (await preprodPaused(db, latest.bindings))
          );
        });
        status("deferred");
        return paused ? 0 : 1;
      }
      status(childRan || role === "preprod" ? "failed" : "refused");
      return childRan || role === "preprod" ? 1 : 2;
    };

    status("unknown");
    const before = await transaction(
      db,
      async () => {
        if (role === "preprod")
          await lockSchemas(db, undefined, earlierSchemas);
        else await lockSchemas(db);
        const state = await readPlacement(db, destination);
        if (state.state !== "ready" || state.record.checkpoint)
          return {
            kind: "refused",
            defer:
              state.state === "invalid" &&
              /^binding (namespaces|membership|splitLedgerOids)\.preprod$/.test(
                state.check,
              ),
          } as const;
        latest = state.record;
        if (role === "preprod" && (await resetActive(db, latest.bindings)))
          return { kind: "refused", defer: true } as const;
        const observation = await inspect(latest);
        foreign = observation.rolledBackForeign;
        if (observation.state === "L-CURRENT")
          return { kind: "current" } as const;
        if (observation.state !== "L-PENDING")
          return { kind: "refused", defer: true } as const;
        const written = await checkpoint(db, latest.revision, {
          ...step,
          artifact: artifact.digest,
          ledger: observation.digest,
        });
        if (written === "conflict")
          return { kind: "refused", defer: false } as const;
        return { kind: "pending", digest: observation.digest } as const;
      },
      (value) => value.kind === "pending",
    );
    if (before.kind === "refused") return fail(before.defer);
    if (before.kind === "current") {
      status("up-to-date");
      continue;
    }

    const unchanged = () =>
      transaction(db, async () => {
        await lockSchemas(db);
        const state = await readPlacement(db, destination);
        if (
          state.state !== "ready" ||
          !matching(state.record) ||
          state.record.checkpoint?.ledger !== before.digest ||
          state.record.checkpoint.artifact !== artifact.digest
        )
          return false;
        if (
          role === "preprod" &&
          (await resetActive(db, state.record.bindings))
        )
          return false;
        const observation = await inspect(state.record);
        return (
          observation.state === "L-PENDING" &&
          observation.digest === before.digest
        );
      });
    let retry = false;
    const code = await migrateDeployWithRetry({
      run: async () => {
        if (retry && !(await unchanged()))
          return { code: 1, output: "", retryable: false };
        return holdSchemas(db, step, () => {
          childRan = true;
          return (options.child ?? runDeployChild)({
            destination: { ...destination, role },
            runId,
            artifact,
            timeoutMs: options.timeoutMs ?? 300_000,
          });
        });
      },
      isRetryable: async (result) => {
        retry = result.retryable && (await unchanged());
        return retry;
      },
      delaysMs: options.delaysMs,
      wait: options.wait ?? wait,
      log: options.log ?? console.info,
    });
    if (code !== 0) return fail(true);

    const closed = await transaction(
      db,
      async () => {
        await lockSchemas(db);
        const state = await readPlacement(db, destination);
        if (
          (state.state !== "ready" && state.state !== "step") ||
          !matching(state.record)
        )
          return false;
        const record = state.record;
        const observation = await inspect(record);
        foreign = observation.rolledBackForeign;
        if (observation.state !== "L-CURRENT") return false;
        let revision = record.revision;
        if (state.state === "step") {
          const { rows } = await db.query<{ name: string }>(
            `SELECT relname AS name FROM pg_catalog.pg_class WHERE relnamespace OPERATOR(pg_catalog.=) $1::pg_catalog.oid
            AND relkind OPERATOR(pg_catalog.=) ANY('{r,p}'::pg_catalog."char"[])`,
            [record.bindings.namespaces[role]],
          );
          const old = new Map(record.checkpoint!.members);
          const live = new Set(rows.map(({ name }) => name));
          const added = [...live].filter((name) => !old.has(name));
          const removed = [...old.keys()].filter((name) => !live.has(name));
          try {
            if (
              (await reseal(db, revision, { ...step, added, removed })) ===
              "conflict"
            )
              return false;
          } catch (error) {
            if (
              error instanceof RehearsalError &&
              error.message === "Declared placement membership differs."
            )
              return false;
            throw error;
          }
          revision = String(BigInt(revision) + 1n);
        }
        if ((await stepEnd(db, revision, step)) === "conflict") return false;
        const ended = await readPlacement(db, destination);
        if (ended.state !== "ready" || ended.record.checkpoint) return false;
        latest = ended.record;
        return true;
      },
      (success) => success,
    );
    if (!closed) return fail(true);
    status("applied");
  }
  return 0;
}

export async function runDeploySupervisor(options: Options = {}) {
  const {
    artifact = releaseArtifact,
    env = process.env,
    log = console.info,
  } = options;
  const summary = new Map<Role, string>();
  let reason = "no release artifact";
  try {
    if (!artifact) return 2;
    reason = roles.every(
      (role) => env[`DATABASE_SCHEMA_${role.toUpperCase()}`] === "public",
    )
      ? "use prisma:migrate:deploy"
      : "deployment destination refused";
    const destination = admitDestination(
      "deploy",
      "shared",
      env,
      options.listeners,
    );
    const runId = randomUUID();
    const environment = (role: Role) =>
      childEnvironment({ ...destination, role }, runId);
    const environments = {
      shared: environment("shared"),
      mainnet: environment("mainnet"),
      preprod: environment("preprod"),
    };
    reason = "deployment config refused";
    const verified = await verifyArtifact(artifact, environments);
    reason = "outcome unknown";
    const result = await withPlacement(destination, ({ db, state }) =>
      supervise(db, state, destination, verified, runId, options, summary),
    );
    if (result.outcome === "done") return result.value;
    reason = result.outcome === "busy" ? "placement busy" : "placement refused";
    return result.outcome === "busy" ? 75 : 2;
  } catch {
    if (summary.size) log("deployment outcome unknown");
    return reason === "outcome unknown" ? 1 : 2;
  } finally {
    if (!summary.size)
      summary.set(
        "shared",
        (reason === "outcome unknown" ? "failed " : "refused ") + reason,
      );
    for (const role of roles)
      log(`step=${role} status=${summary.get(role) ?? "not-run"}`);
  }
}
