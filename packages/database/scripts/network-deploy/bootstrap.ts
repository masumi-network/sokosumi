import { seedBaselineReferences } from "../baseline-reference/seed.js";
import { RehearsalError } from "../network-rehearsal/catalog.js";
import { admitDestination } from "../network-rehearsal/destination.js";
import { inventory, lockRelations } from "../network-rehearsal/placement.js";
import { withPlacement } from "../network-rehearsal/placement-session.js";
import { bootstrapEmpty, type Format1 } from "../network-rehearsal/record.js";
import { type Role, releaseArtifact, roles } from "./artifact.js";
import { childEnvironment, runDeployChild } from "./child.js";
import * as sup from "./supervisor.js";

type Options = Parameters<typeof sup.prepareDeployment>[0];
const emptyRefusal =
  /^(Database is not empty:|Template is not a clean twin:|Catalog check cannot read )/;
const cfgErr = /^(no release artifact|deployment config refused)$/;
const unbound = { allowUnbound: true } as const;
const vendor = [{ schema: "shared" as const, name: "vendor" }];

export async function runBootstrapDeploy(options: Options = {}) {
  const {
    artifact: input = releaseArtifact,
    env = process.env,
    log = console.info,
  } = options;
  const summary = new Map<Role, string>();
  let reason = "deployment destination refused";
  let started = false;
  const refuse = (why: string) => (summary.set("shared", `refused ${why}`), 2);
  const tail = (sep = "; ") => (started ? `${sep}bootstrap not finished` : "");
  const fail = (r: Role) => (summary.set(r, `failed${tail(" ")}`), 1);
  try {
    if (!input) throw new Error("no release artifact");
    if (roles.some((r) => !input.roles[r].migrations.length))
      throw new Error("deployment config refused");
    const { VERCEL_ENV: _, DATABASE_URL: __, ...tplEnv } = env;
    tplEnv.DATABASE_URL_UNPOOLED = env.NETWORK_BOOTSTRAP_TEMPLATE_URL;
    const tpl = admitDestination("deploy", "shared", tplEnv, options.listeners);
    childEnvironment(tpl, "0");
    const prep = await sup.prepareDeployment(options);
    const { destination: dst, runId, artifact } = prep;
    if (
      tpl.endpointDigest !== dst.endpointDigest ||
      tpl.pgConfig.database === dst.pgConfig.database
    )
      return 2;
    reason = "outcome unknown";
    const run = await withPlacement(dst, async ({ db, state, quiescence }) => {
      const busy = Object.entries(quiescence).flatMap(([k, n]) =>
        n > 0 ? [`${k}=${n}`] : [],
      );
      if (busy.length) return refuse(`not quiescent (${busy.join(" ")})`);
      if (state.state !== "old-public") {
        const rec = "record" in state ? state.record : null;
        return refuse(
          rec?.origin === "empty" &&
            roles.some((r) => rec.receipts[r] === "pending")
            ? "unfinished bootstrap"
            : state.state === "step" || rec?.checkpoint
              ? "open checkpoint"
              : state.state === "pending"
                ? "move origin"
                : state.state,
        );
      }
      started = true;
      try {
        await bootstrapEmpty(db, dst, tpl, runId);
      } catch (e) {
        if (e instanceof RehearsalError && emptyRefusal.test(e.message)) {
          started = false;
          return refuse(e.message);
        }
        throw e;
      }
      const seed = async () => {
        await seedBaselineReferences({
          kind: "fresh",
          sharedTransaction: async (write) => {
            const rel = await inventory(db, vendor);
            await lockRelations(db, rel, "ROW EXCLUSIVE");
            await write(db);
          },
        });
      };
      let latest: Format1 | null = null;
      const runChild = options.child ?? runDeployChild;
      const timeoutMs = options.timeoutMs ?? 300_000;
      for (const role of roles) {
        const ctx = { db, step: { destination: dst, runId, role }, artifact };
        summary.set(role, "unknown");
        const before = await sup.openRoleStep(
          ctx,
          {
            placement: async (s) =>
              s.state === "pending" &&
              s.record.origin === "empty" &&
              !s.record.checkpoint &&
              s.record.receipts[role] === "pending"
                ? s.record
                : { defer: false },
            ledger: (o) => (o.state === "L-ABSENT" ? "pending" : false),
          },
          unbound,
        );
        if (before.kind !== "pending") return fail(role);
        const child = () =>
          runChild({
            destination: { ...dst, role },
            runId,
            artifact,
            timeoutMs,
          });
        const held = sup.runHeldRoleStep;
        if (await held(ctx, before.digest, child, options, unbound))
          return fail(role);
        const closed = await sup.closeRoleStep(ctx, sup.liveMembershipDiff, {
          seal: true,
          allowUnbound: true,
          afterSeal: role === "shared" ? seed : undefined,
        });
        if (!closed.record) return fail(role);
        latest = closed.record;
        summary.set(role, "applied");
      }
      return latest?.origin === "empty" &&
        !latest.checkpoint &&
        roles.every((r) => latest.receipts[r] === "applied on empty")
        ? 0
        : fail("preprod");
    });
    if (run.outcome === "done") return run.value;
    reason = run.outcome === "busy" ? "placement busy" : "placement refused";
    return run.outcome === "busy" ? 75 : 2;
  } catch (e) {
    const m = e instanceof Error ? e.message : "";
    if (reason !== "outcome unknown" && cfgErr.test(m)) reason = m;
    if (summary.size) log(`deployment outcome unknown${tail()}`);
    return reason === "outcome unknown" ? 1 : 2;
  } finally {
    const prefix = reason === "outcome unknown" ? "failed " : "refused ";
    if (!summary.size) summary.set("shared", `${prefix}${reason}${tail()}`);
    for (const role of roles)
      log(`step=${role} status=${summary.get(role) ?? "not-run"}`);
  }
}
