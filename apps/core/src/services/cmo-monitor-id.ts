import { createHash } from "node:crypto";
/** Monitors `cmoSeoMonitors` reads per Project, so the generations a Project can have. */
export const MONITORS_READ = 20;
/** A stable UUID per Project and monitor generation, so a retried sync makes one monitor. */
export function operationIdFor(projectId: string, generation: number): string {
  const hex = createHash("sha256")
    .update(`cmo-seo-weekly:${projectId}:${generation}`)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function isCmoMonitorOperation(projectId: string, operationId: string) {
  return Array.from({ length: MONITORS_READ }, (_, generation) =>
    operationIdFor(projectId, generation),
  ).includes(operationId);
}
