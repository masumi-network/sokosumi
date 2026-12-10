import { isDeepStrictEqual } from "node:util";
import {
  admitDestination,
  type Destination,
} from "../network-rehearsal/destination.js";
import { isValidOutsideWitness } from "../network-rehearsal/outside-surface.js";
import { lockSchemas } from "../network-rehearsal/placement.js";
import { withPlacement } from "../network-rehearsal/placement-session.js";
import {
  type RecordState,
  readPlacement,
} from "../network-rehearsal/record.js";
import { type Role, roles } from "./artifact.js";
import { childEnvironment, runResolveChild } from "./child.js";
import { type AssetOutcome, checkThreeSchemaDrift } from "./drift.js";
import { inspectLedger } from "./ledger.js";
import * as sup from "./supervisor.js";

interface Options
  extends NonNullable<Parameters<typeof sup.prepareDeployment>[0]> {
  referenceEnv?: NodeJS.ProcessEnv;
  dump?: { pgDump?: string };
  expectedOutcome?: AssetOutcome;
  resolveChild?: typeof runResolveChild;
}
const unbound = { allowUnbound: true } as const;

function refusal(state: RecordState) {
  if (state.state === "step" || ("record" in state && state.record.checkpoint))
    return `${state.state} open checkpoint: reconcile`;
  if (state.state === "invalid") return `invalid ${state.check}`;
  if (state.state !== "pending") return state.state;
  if (state.record.origin !== "move") return "pending origin empty";
  if (!isValidOutsideWitness(state.record.outside))
    return "pending outside witness required";
  if (roles.some((r) => state.record.receipts[r] === "applied on empty"))
    return "pending contradictory receipt";
  if (
    roles.some(
      (role, i) =>
        state.record.receipts[role] === "resolved on move" &&
        roles.slice(0, i).some((r) => state.record.receipts[r] === "pending"),
    )
  )
    return "pending non-prefix receipts";
  return null;
}

function dumpUrl(destination: Destination) {
  if (destination.transport !== "tls") throw new Error("TLS required");
  const url = new URL(destination.prismaUrl);
  url.searchParams.set(
    "sslrootcert",
    process.env.NETWORK_DEPLOY_CA_FILE ?? "system",
  );
  url.searchParams.set("channel_binding", "require");
  return url;
}

export async function registerMoveBaselines(options: Options = {}) {
  const { env = process.env, log = console.info } = options;
  const summary = new Map<Role, string>();
  let reason = "registration inputs refused";
  const refuse = (why: string) => (summary.set("shared", `refused ${why}`), 2);
  try {
    if (!options.dump) return refuse("dump comparison required");
    const { destination, runId, artifact } =
      await sup.prepareDeployment(options);
    if (roles.some((r) => artifact.roles[r].migrations.length !== 1))
      return refuse("single baseline artifact required");
    const { VERCEL_ENV: _, DATABASE_URL: __, ...referenceEnv } = env;
    referenceEnv.DATABASE_URL_UNPOOLED = env.NETWORK_MOVE_REFERENCE_URL;
    const reference = admitDestination(
      "deploy",
      "shared",
      options.referenceEnv ?? referenceEnv,
      options.listeners,
    );
    childEnvironment(reference, runId);
    const dump = {
      ...options.dump,
      targetUrl: dumpUrl(destination),
      expectedUrl: dumpUrl(reference),
    };
    if (
      destination.endpointDigest === reference.endpointDigest &&
      destination.pgConfig.database === reference.pgConfig.database
    )
      return refuse("reference database invalid");
    reason = "registration outcome unknown";
    const result = await withPlacement(
      destination,
      async ({ db, state, quiescence }) => {
        const busy = Object.entries(quiescence).flatMap(([k, n]) =>
          n > 0 ? [`${k}=${n}`] : [],
        );
        if (busy.length) return refuse(`not quiescent (${busy.join(" ")})`);
        const why = refusal(state);
        if (why) return refuse(why);
        if (
          state.state !== "pending" ||
          state.record.origin !== "move" ||
          !isValidOutsideWitness(state.record.outside)
        )
          return refuse(why ?? state.state);
        const originalOutside = structuredClone(state.record.outside);
        const checked = await withPlacement(
          reference,
          async ({ db: expected, state: ref }) => {
            if (
              ref.state !== "ready" ||
              ref.record.origin !== "empty" ||
              ref.record.checkpoint ||
              roles.some(
                (r) => ref.record.receipts[r] !== "applied on empty",
              ) ||
              (ref.record.bindings.databaseOid ===
                state.record.bindings.databaseOid &&
                reference.endpointDigest === destination.endpointDigest)
            )
              return false;
            const current = await sup.transaction(expected, async () => {
              await lockSchemas(expected);
              for (const role of roles) {
                const o = await inspectLedger(
                  expected,
                  ref.record,
                  role,
                  artifact.roles[role].migrations,
                );
                if (o.state !== "L-CURRENT") return false;
              }
              return true;
            });
            if (!current) return false;
            const drift = await checkThreeSchemaDrift(db, expected, {
              allowPlacementRecord: true,
              allowMoveMarkerRunId: state.record.runId,
              outside: originalOutside,
              expectedOutcome: options.expectedOutcome,
              dump,
            });
            if (!drift.ok) {
              for (const d of drift.differences)
                log(
                  `drift source=${d.source} schema=${["public", ...roles].includes(d.schema) ? d.schema : "redacted"} key=redacted reason=differs`,
                );
              return false;
            }
            return true;
          },
        );
        if (checked.outcome !== "done" || !checked.value)
          return refuse("reference invalid or schema drift detected");
        let wrote = false;
        for (const role of roles) {
          const ctx = { db, step: { destination, runId, role }, artifact };
          let sealed = false;
          let detail = "ledger refused";
          const fail = () => {
            summary.set(role, `${wrote ? "failed" : "refused"} ${detail}`);
            return wrote ? 1 : 2;
          };
          summary.set(role, "unknown");
          const before = await sup.openRoleStep(
            ctx,
            {
              placement: async (s) => {
                const why = refusal(s);
                if (why || s.state !== "pending") {
                  detail = why ?? s.state;
                  return { defer: false };
                }
                if (
                  s.record.origin !== "move" ||
                  !isDeepStrictEqual(s.record.outside, originalOutside)
                ) {
                  detail = "outside witness changed";
                  return { defer: false };
                }
                sealed = s.record.receipts[role] === "resolved on move";
                return s.record;
              },
              ledger: (o) => {
                detail = o.state;
                if (sealed) return o.state === "L-CURRENT" ? "current" : false;
                return ["L-ABSENT", "L-EMPTY", "L-CURRENT"].includes(o.state)
                  ? "pending"
                  : false;
              },
            },
            unbound,
          );
          if (before.kind === "refused") return fail();
          if (before.kind === "current") {
            summary.set(role, "up-to-date");
            continue;
          }
          wrote = true;
          if (before.observation.state !== "L-CURRENT") {
            const child = () => {
              return (options.resolveChild ?? runResolveChild)({
                destination: { ...destination, role },
                runId,
                artifact,
                mode: "applied",
                migrationName: artifact.roles[role].migrations[0].name,
                timeoutMs: options.timeoutMs ?? 300_000,
              });
            };
            if (
              await sup.runHeldRoleStep(
                ctx,
                before.digest,
                child,
                options,
                unbound,
              )
            ) {
              detail = "resolve failed";
              return fail();
            }
          }
          const closed = await sup.closeRoleStep(
            ctx,
            async () => ({ added: ["_prisma_migrations"], removed: [] }),
            {
              seal: true,
              allowUnbound: true,
              afterSeal: async () => {
                const s = await readPlacement(db, destination);
                if (
                  !("record" in s) ||
                  s.record.origin !== "move" ||
                  !isDeepStrictEqual(s.record.outside, originalOutside)
                )
                  throw new Error("Move origin required.");
              },
            },
          );
          if (!closed.record) {
            summary.set(role, "failed closing verification");
            return 1;
          }
          summary.set(role, "resolved");
        }
        const final = await sup.transaction(db, async () => {
          await lockSchemas(db);
          return readPlacement(db, destination);
        });
        if (
          final.state !== "ready" ||
          final.record.origin !== "move" ||
          !isDeepStrictEqual(final.record.outside, originalOutside) ||
          roles.some((r) => final.record.receipts[r] !== "resolved on move")
        ) {
          summary.set("preprod", "failed final placement verification");
          return 1;
        }
        return 0;
      },
    );
    if (result.outcome === "done") return result.value;
    reason = result.outcome === "busy" ? "placement busy" : "placement refused";
    return result.outcome === "busy" ? 75 : 2;
  } catch {
    if (reason === "registration outcome unknown") log(reason);
    return reason === "registration outcome unknown" ? 1 : 2;
  } finally {
    if (!summary.size)
      summary.set(
        "shared",
        `${reason === "registration outcome unknown" ? "unknown" : "refused"} ${reason}`,
      );
    for (const role of roles)
      log(`step=${role} status=${summary.get(role) ?? "not-run"}`);
  }
}
