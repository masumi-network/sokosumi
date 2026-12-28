import { createHmac } from "node:crypto";
import { z } from "zod";

const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const share = z.int().min(0).max(10_000);
const allocation = z.strictObject({
  test: name,
  epoch: z.int().positive(),
  enrollmentBps: share,
  candidateBps: share,
  candidate: name,
});
export const assignmentSchema = allocation.extend({
  surface: name,
  environment: name,
  indexId: z.string().min(1),
  arm: z.enum(["outside", "A", "B"]),
  release: name,
});
export type Assignment = z.infer<typeof assignmentSchema>;

type Policy = {
  windowDays: number;
  timeLimit: number;
  costLimit: number;
};
export interface ExperimentAdapter<T> {
  surface: string;
  control: string;
  releases: readonly string[];
  policy: Policy;
  // The host reads and saves this decision in the same transaction as the job.
  previous: (context: T, test: string) => Promise<unknown>;
}

export interface ExperimentAdmission {
  unit: string;
  environment: string;
  indexId: string;
  // Server-only configuration. No client input may be passed here.
  key?: string;
  config?: string;
}

function readConfig(config: string, surface: string) {
  try {
    const raw = z.record(name, z.unknown()).parse(JSON.parse(config));
    return allocation.safeParse(raw[surface]).data;
  } catch {
    return undefined;
  }
}

/** Disabled unless configured. Returning undefined runs the product's ordinary control path. */
export async function assignExperiment<T>(
  adapter: ExperimentAdapter<T>,
  context: T,
  { unit, environment, indexId, key, config }: ExperimentAdmission,
): Promise<Assignment | undefined> {
  if (!config || !key || key.length < 32 || !unit) return;
  const { surface, releases, control } = adapter;
  const policy = readConfig(config, surface);
  if (!policy || !releases.includes(policy.candidate)) return;

  const previous = await adapter.previous(context, policy.test);
  if (previous != null) {
    const stored = assignmentSchema.safeParse(previous).data;
    if (
      !stored ||
      stored.surface !== surface ||
      stored.environment !== environment ||
      stored.test !== policy.test ||
      !releases.includes(stored.release) ||
      stored.release !== (stored.arm === "B" ? stored.candidate : control)
    )
      return;
    return stored;
  }
  // No epoch in the key. A ramp changes the thresholds only for undecided units.
  const bucket = (purpose: string) => {
    const digest = createHmac("sha256", key)
      .update(
        JSON.stringify([environment, surface, policy.test, unit, purpose]),
      )
      .digest();
    return Math.floor((digest.readUInt32BE(0) / 2 ** 32) * 10_000);
  };
  const arm =
    bucket("enroll") >= policy.enrollmentBps
      ? "outside"
      : bucket("arm") < policy.candidateBps
        ? "B"
        : "A";
  return {
    ...policy,
    surface,
    environment,
    indexId,
    arm,
    release: arm === "B" ? policy.candidate : control,
  };
}
