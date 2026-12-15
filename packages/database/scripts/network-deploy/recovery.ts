import type { Client } from "pg";
import { RehearsalError } from "../network-rehearsal/catalog.js";
import type { Destination } from "../network-rehearsal/destination.js";
import { lockSchemas } from "../network-rehearsal/placement.js";
import {
  holdSchemas,
  type Quiescence,
  withPlacement,
} from "../network-rehearsal/placement-session.js";
import {
  type Format1,
  type RecordState,
  readPlacement,
  reseal,
  type Step,
  stepEnd,
} from "../network-rehearsal/record.js";
import { type DeployArtifact, type Role, roles } from "./artifact.js";
import { runResolveChild } from "./child.js";
import { inspectLedger } from "./ledger.js";
import {
  liveMembershipDiff,
  prepareDeployment,
  transaction,
} from "./supervisor.js";

type Options = NonNullable<Parameters<typeof prepareDeployment>[0]> & {
  resolve?: typeof runResolveChild;
};
type Action =
  | { kind: "report" }
  | { kind: "close" }
  | { kind: "applied" | "rolled-back"; name: string };
type Outcome = [code: number, status: string];
const migrationName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;

function parse(args: readonly string[]): Action | null {
  if (!args.length) return { kind: "report" };
  if (args.length === 1 && args[0] === "--close") return { kind: "close" };
  const [flag, name] = args;
  if (
    args.length === 2 &&
    (flag === "--applied" || flag === "--rolled-back") &&
    migrationName.test(name)
  )
    return { kind: flag === "--applied" ? "applied" : "rolled-back", name };
  return null;
}

// Ends the open step. A ledger-only close and a pending moved role may only have created the ledger table; any drift after a rolled-back resolution fails the reseal.
async function end(
  db: Client,
  record: Format1,
  step: Step,
  drifted: boolean,
  ledgerOnly: boolean,
): Promise<Outcome> {
  let revision = record.revision;
  if (drifted) {
    const diff =
      ledgerOnly ||
      (record.origin === "move" && record.receipts[step.role] === "pending")
        ? { added: ["_prisma_migrations"], removed: [] }
        : await liveMembershipDiff(db, record, step.role);
    try {
      if ((await reseal(db, revision, { ...step, ...diff })) !== "advanced")
        return [1, "failed placement conflict"];
    } catch (error) {
      if (
        error instanceof RehearsalError &&
        error.message === "Declared placement membership differs."
      )
        return [1, "failed membership differs"];
      throw error;
    }
    revision = String(BigInt(revision) + 1n);
  }
  if ((await stepEnd(db, revision, step)) !== "advanced")
    return [1, "failed placement conflict"];
  return [0, "closed"];
}

async function reconcile(
  db: Client,
  destination: Destination,
  artifact: DeployArtifact,
  action: Action,
  {
    state: initial,
    quiescence,
  }: { state: RecordState; quiescence: Quiescence },
  options: Options,
  log: (line: string) => void,
): Promise<Outcome> {
  const active = Object.entries(quiescence).filter(([, count]) => count);
  if (active.length)
    return [2, "refused " + active.map(([k, n]) => `${k}=${n}`).join(" ")];
  if (!("record" in initial) || !initial.record.checkpoint)
    return [
      2,
      "refused placement " +
        (initial.state === "invalid" ? initial.check : initial.state),
    ];
  const observe = (record: Format1, role: Role) =>
    inspectLedger(db, record, role, artifact.roles[role].migrations, {
      allowUnbound: true,
    });
  const inspected = await transaction(
    db,
    async () => {
      await lockSchemas(db);
      const state = await readPlacement(db, destination);
      if (!("record" in state) || !state.record.checkpoint)
        return [1, "failed placement changed"] as Outcome;
      const { record } = state;
      const open = record.checkpoint!;
      const step = { destination, runId: open.runId, role: open.role };
      const drifted = state.state === "step";
      const before = await observe(record, open.role);
      if (action.kind === "report") {
        log(
          `checkpoint role=${open.role} artifactMatch=${open.artifact === artifact.digest} membershipDrifted=${drifted}`,
        );
        for (const role of roles) {
          const seen =
            role === open.role ? before : await observe(record, role);
          const names = seen.unfinished.map(({ name }) =>
            migrationName.test(name) ? name : "invalid",
          );
          log(
            `ledger role=${role} state=${seen.state} applied=${seen.applied}/${artifact.roles[role].migrations.length} prefixMatches=${seen.prefixMatches} unfinished=${names.join(",") || "none"} rolledBackForeign=${seen.rolledBackForeign}`,
          );
        }
        return [2, "operator decision required"] as Outcome;
      }
      if (action.kind === "close") {
        // A checkpoint opened on an absent ledger records a null ledger OID; pre-SQL then means still absent.
        const unchanged =
          !drifted &&
          before.digest === open.ledger &&
          (record.splitLedgerOids?.[open.role]
            ? before.state === "L-PENDING" || before.state === "L-EMPTY"
            : before.state === "L-ABSENT");
        // A child that died after creating the ledger table on an absent ledger leaves it empty.
        const ledgerCreated =
          drifted &&
          !record.splitLedgerOids?.[open.role] &&
          before.state === "L-EMPTY" &&
          before.digest === open.ledger;
        if (!unchanged && !ledgerCreated && before.state !== "L-CURRENT")
          return [
            2,
            `refused ledger ${before.state}` +
              (drifted
                ? " membership differs"
                : before.digest !== open.ledger
                  ? " digest differs"
                  : ""),
          ] as Outcome;
        return end(db, record, step, drifted, ledgerCreated);
      }
      if (before.state !== "L-UNFINISHED")
        return [2, `refused ledger ${before.state}`] as Outcome;
      if (!before.prefixMatches)
        return [2, "refused finished prefix mismatch"] as Outcome;
      if (
        before.unfinished.length !== 1 ||
        before.unfinished[0].name !== action.name
      )
        return [2, "refused unfinished migration differs"] as Outcome;
      if (
        action.kind === "applied" &&
        artifact.roles[open.role].migrations[before.applied]?.name !==
          action.name
      )
        return [2, "refused not the next migration"] as Outcome;
      if (action.kind === "rolled-back" && drifted)
        return [
          2,
          "refused partial effects: schema membership differs",
        ] as Outcome;
      return { step, before, action };
    },
    (value) => Array.isArray(value) && value[0] === 0,
  );
  if (Array.isArray(inspected)) return inspected;
  const { step, before, action: resolution } = inspected;
  const child = await holdSchemas(db, step, () =>
    (options.resolve ?? runResolveChild)({
      destination: { ...destination, role: step.role },
      runId: step.runId,
      artifact,
      mode: resolution.kind,
      migrationName: resolution.name,
      timeoutMs: options.timeoutMs ?? 300_000,
    }),
  );
  if (child.code !== 0) return [1, "failed resolve child"];
  return transaction(
    db,
    async (): Promise<Outcome> => {
      await lockSchemas(db);
      const state = await readPlacement(db, destination);
      if (
        !("record" in state) ||
        state.record.checkpoint?.runId !== step.runId ||
        state.record.checkpoint.role !== step.role
      )
        return [1, "failed placement changed"];
      const after = await observe(state.record, step.role);
      const settled =
        resolution.kind === "rolled-back"
          ? (after.state === "L-PENDING" ||
              after.state === "L-EMPTY" ||
              after.state === "L-CURRENT") &&
            after.applied === before.applied
          : (after.state === "L-PENDING" || after.state === "L-CURRENT") &&
            after.applied === before.applied + 1;
      if (!settled) return [1, `failed ledger ${after.state}`];
      return end(
        db,
        state.record,
        step,
        state.state === "step",
        resolution.kind === "rolled-back",
      );
    },
    ([code]) => code === 0,
  );
}

export async function runReconcile(
  args: readonly string[],
  options: Options = {},
) {
  const log = options.log ?? console.info;
  let status = "refused arguments";
  let connecting = false;
  try {
    const action = parse(args);
    if (!action) return 2;
    status = "refused admission";
    const { destination, artifact } = await prepareDeployment(options);
    connecting = true;
    const result = await withPlacement(destination, (placement) =>
      reconcile(
        placement.db,
        destination,
        artifact,
        action,
        placement,
        options,
        log,
      ),
    );
    if (result.outcome === "done") {
      status = result.value[1];
      return result.value[0];
    }
    status = "refused placement " + result.outcome;
    return result.outcome === "busy" ? 75 : 2;
  } catch {
    if (!connecting) return 2;
    status = "failed reconcile outcome unknown";
    return 1;
  } finally {
    log(`step=reconcile status=${status}`);
  }
}
