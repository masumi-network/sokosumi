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
  boundPlacement,
  checkpoint,
  type RecordState,
  readPlacement,
  reseal,
  type Step,
  sealReceipt,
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
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  listeners?: readonly string[];
  artifact?: DeployArtifact | null;
  timeoutMs?: number;
  child?: typeof runDeployChild;
  delaysMs?: readonly number[];
  wait?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
  // Set only after a preview copy of production was rebound: its ledger may hold newer migrations.
  previewCopy?: true;
};

export async function transaction<T>(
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

type Placement = ReturnType<typeof boundPlacement>["record"];
type Observation = Awaited<ReturnType<typeof inspectLedger>>;
type StepContext = { db: Client; step: Step; artifact: DeployArtifact };
const matching = (record: Placement, step: Step) =>
  record.checkpoint?.role === step.role &&
  record.checkpoint.runId === step.runId;

export async function openRoleStep(
  { db, step, artifact }: StepContext,
  admit: {
    placement: (state: RecordState) => Promise<Placement | { defer: boolean }>;
    ledger: (observation: Observation) => "current" | "pending" | false;
  },
  ledgerOptions: { allowUnbound?: true } = {},
) {
  return transaction(
    db,
    async () => {
      if (step.role === "preprod")
        await lockSchemas(db, undefined, earlierSchemas);
      else await lockSchemas(db);
      const admitted = await admit.placement(
        await readPlacement(db, step.destination),
      );
      if ("defer" in admitted)
        return { kind: "refused", defer: admitted.defer } as const;
      const observation = await inspectLedger(
        db,
        admitted,
        step.role,
        artifact.roles[step.role].migrations,
        ledgerOptions,
      );
      const kind = admit.ledger(observation);
      if (!kind) return { kind: "refused", defer: true, observation } as const;
      if (kind === "current") return { kind, observation } as const;
      const written = await checkpoint(db, admitted.revision, {
        ...step,
        artifact: artifact.digest,
        ledger: observation.digest!,
      });
      if (written === "conflict")
        return { kind: "refused", defer: false, observation } as const;
      return { kind, digest: observation.digest!, observation } as const;
    },
    (value) => value.kind === "pending",
  );
}

export async function runHeldRoleStep(
  { db, step, artifact }: StepContext,
  before: string,
  child: () => ReturnType<typeof runDeployChild>,
  retryOptions: Pick<Options, "delaysMs" | "wait" | "log" | "signal"> = {},
  ledgerOptions: { allowUnbound?: true } = {},
) {
  const { role, destination } = step;
  const unchanged = () =>
    transaction(db, async () => {
      await lockSchemas(db);
      const state = await readPlacement(db, destination);
      if (
        (state.state !== "ready" &&
          !(
            ledgerOptions.allowUnbound === true && state.state === "pending"
          )) ||
        !matching(state.record, step) ||
        state.record.checkpoint?.ledger !== before ||
        state.record.checkpoint.artifact !== artifact.digest
      )
        return false;
      if (
        role === "preprod" &&
        state.state === "ready" &&
        (await resetActive(db, state.record.bindings))
      )
        return false;
      const observation = await inspectLedger(
        db,
        state.record,
        role,
        artifact.roles[role].migrations,
        ledgerOptions,
      );
      return (
        (observation.state === "L-PENDING" ||
          (ledgerOptions.allowUnbound === true &&
            (observation.state === "L-EMPTY" ||
              observation.state === "L-ABSENT"))) &&
        observation.digest === before
      );
    });
  let retry = false;
  return migrateDeployWithRetry({
    run: async () => {
      retryOptions.signal?.throwIfAborted();
      if (retry && !(await unchanged()))
        return { code: 1, output: "", retryable: false };
      return holdSchemas(db, step, child);
    },
    isRetryable: async (result) => {
      retry = result.retryable && (await unchanged());
      return retry;
    },
    delaysMs: retryOptions.delaysMs,
    wait: (ms) => {
      retryOptions.signal?.throwIfAborted();
      return (
        retryOptions.wait?.(ms) ??
        wait(ms, undefined, { signal: retryOptions.signal })
      );
    },
    log: retryOptions.log ?? console.info,
  });
}

export async function liveMembershipDiff(
  db: Client,
  record: Placement,
  role: Role,
) {
  const { rows } = await db.query<{ name: string }>(
    `SELECT relname AS name FROM pg_catalog.pg_class WHERE relnamespace OPERATOR(pg_catalog.=) $1::pg_catalog.oid
            AND relkind OPERATOR(pg_catalog.=) ANY('{r,p}'::pg_catalog."char"[])`,
    [record.bindings.namespaces[role]],
  );
  const old = new Map(record.checkpoint!.members);
  const live = new Set(rows.map(({ name }) => name));
  return {
    added: [...live].filter((name) => !old.has(name)),
    removed: [...old.keys()].filter((name) => !live.has(name)),
  };
}

export async function closeRoleStep(
  { db, step, artifact }: StepContext,
  changes = liveMembershipDiff,
  finish: {
    seal?: true;
    afterSeal?: () => Promise<void>;
    allowUnbound?: true;
  } = {},
) {
  return transaction(
    db,
    async () => {
      await lockSchemas(db);
      const state = await readPlacement(db, step.destination);
      if (
        (state.state !== "ready" &&
          state.state !== "step" &&
          !(finish.seal && state.state === "pending")) ||
        !matching(state.record, step)
      )
        return { record: null };
      const record = state.record;
      const observation = await inspectLedger(
        db,
        record,
        step.role,
        artifact.roles[step.role].migrations,
        finish.allowUnbound ? { allowUnbound: true } : {},
      );
      if (observation.state !== "L-CURRENT")
        return { record: null, observation };
      let revision = record.revision;
      if (state.state === "step") {
        const diff = await changes(db, record, step.role);
        try {
          if ((await reseal(db, revision, { ...step, ...diff })) === "conflict")
            return { record: null, observation };
        } catch (error) {
          if (
            error instanceof RehearsalError &&
            error.message === "Declared placement membership differs."
          )
            return { record: null, observation };
          throw error;
        }
        revision = String(BigInt(revision) + 1n);
      }
      if (finish.seal) {
        if ((await sealReceipt(db, revision, step)) === "conflict")
          return { record: null, observation };
        revision = String(BigInt(revision) + 1n);
      }
      if ((await stepEnd(db, revision, step)) === "conflict")
        return { record: null, observation };
      const ended = await readPlacement(db, step.destination);
      if (
        (ended.state !== "ready" &&
          !(finish.seal && ended.state === "pending")) ||
        ended.record.checkpoint
      )
        return { record: null, observation };
      await finish.afterSeal?.();
      return { record: ended.record, observation };
    },
    (result) => result.record !== null,
  );
}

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
    options.signal?.throwIfAborted();
    const step = { destination, runId, role };
    const context = { db, step, artifact };
    let foreign = 0;
    const status = (value: string) =>
      summary.set(
        role,
        value + (foreign ? ` rolled-back-foreign=${foreign}` : ""),
      );
    const fail = async (mayDefer: boolean, reason = "") => {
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
      status(
        (childRan || role === "preprod" ? "failed" : "refused") +
          (reason && ` ${reason}`),
      );
      return childRan || role === "preprod" ? 1 : 2;
    };

    status("unknown");
    let placement = "";
    const before = await openRoleStep(context, {
      placement: async (state) => {
        placement =
          state.state === "invalid"
            ? state.check
            : state.state === "ready" && state.record.checkpoint
              ? "checkpoint"
              : state.state;
        if (state.state !== "ready" || state.record.checkpoint)
          return {
            defer:
              state.state === "invalid" &&
              /^binding (namespaces|membership|splitLedgerOids)\.preprod$/.test(
                state.check,
              ),
          };
        latest = state.record;
        if (role === "preprod" && (await resetActive(db, latest.bindings))) {
          placement = "reset";
          return { defer: true };
        }
        return latest;
      },
      ledger: (observation) =>
        observation.state === "L-CURRENT" ||
        (observation.state === "L-AHEAD" && options.previewCopy)
          ? "current"
          : observation.state === "L-PENDING"
            ? "pending"
            : false,
    });
    const expected = artifact.roles[role].migrations.length;
    if (before.observation) foreign = before.observation.rolledBackForeign;
    if (before.kind === "refused")
      return fail(
        before.defer,
        !before.observation
          ? `placement=${placement}`
          : before.observation.state === "L-PENDING"
            ? "checkpoint=conflict"
            : `ledger=${before.observation.state} applied=${before.observation.applied}/${expected}`,
      );
    if (before.kind === "current") {
      const newer = before.observation.applied - expected;
      status(newer > 0 ? `up-to-date newer=${newer}` : "up-to-date");
      continue;
    }
    const code = await runHeldRoleStep(
      context,
      before.digest,
      () => {
        childRan = true;
        return (options.child ?? runDeployChild)({
          destination: { ...destination, role },
          runId,
          artifact,
          timeoutMs: options.timeoutMs ?? 300_000,
        });
      },
      options,
    );
    if (code !== 0) return fail(true);
    const closed = await closeRoleStep(context);
    if (closed.observation) foreign = closed.observation.rolledBackForeign;
    if (!closed.record) return fail(true);
    latest = closed.record;
    status("applied");
  }
  return 0;
}

export async function prepareDeployment(options: Options = {}) {
  const { artifact = releaseArtifact, env = process.env } = options;
  if (!artifact) throw new Error("no release artifact");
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
  const verified = await verifyArtifact(artifact, environments);
  return { destination, runId, artifact: verified };
}

export function printDeploySummary(
  summary: Map<Role, string>,
  log: (line: string) => void,
) {
  for (const role of roles)
    log(`step=${role} status=${summary.get(role) ?? "not-run"}`);
}

export async function runDeploySupervisor(options: Options = {}) {
  const { artifact = releaseArtifact, log = console.info } = options;
  const summary = new Map<Role, string>();
  let reason = "no release artifact";
  try {
    options.signal?.throwIfAborted();
    if (!artifact) return 2;
    reason = "deployment destination refused";
    const {
      destination,
      runId,
      artifact: verified,
    } = await prepareDeployment(options).catch((error) => {
      if (
        error instanceof Error &&
        error.message === "deployment config refused"
      )
        reason = "deployment config refused";
      throw error;
    });
    reason = "outcome unknown";
    const result = await withPlacement(destination, ({ db, state }) =>
      supervise(db, state, destination, verified, runId, options, summary),
    );
    if (result.outcome === "done") return result.value;
    reason = result.outcome === "busy" ? "placement busy" : "placement refused";
    return result.outcome === "busy" ? 75 : 2;
  } catch {
    if (summary.size && !options.signal?.aborted)
      log("deployment outcome unknown");
    return reason === "outcome unknown" ? 1 : 2;
  } finally {
    if (!summary.size && !options.signal?.aborted)
      summary.set(
        "shared",
        (reason === "outcome unknown" ? "failed " : "refused ") + reason,
      );
    if (options.signal?.aborted) log("deployment outcome unknown");
    printDeploySummary(summary, log);
    if (options.signal?.aborted) return 1;
  }
}
