import { availableParallelism } from "node:os";

const cpus = availableParallelism();
export const localMaxWorkers = process.env.CI
  ? undefined
  : Math.min(4, Math.max(1, cpus - 1));
export const largeSuiteMaxWorkers = process.env.CI
  ? undefined
  : Math.min(4, Math.max(1, Math.round(cpus / 2)));
