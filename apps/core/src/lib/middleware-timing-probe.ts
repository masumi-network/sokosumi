import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { EvlogVariables } from "evlog/hono";
import type { Env, MiddlewareHandler } from "hono";

import type { EnvVariables } from "@/lib/hono";

type Stage =
  | "evlog-identity"
  | "auth"
  | "mainnet-guard"
  | "coworker-context"
  | "organization"
  | "network-scope"
  | "workspace"
  | "product-seat"
  | "handler";

interface Measurement {
  milliseconds: number;
  statements: number;
}

interface ProbeScope {
  stages: Partial<Record<Stage, Measurement>>;
  activeStage?: Measurement;
}

const probeScope = new AsyncLocalStorage<ProbeScope>();
const instanceId = randomUUID().slice(0, 8);
let requestsOnInstance = 0;
const routes = new Set([
  "/v1/chats/rooms",
  "/v1/tasks/summary",
  "/v1/projects",
  "/v1/notifications",
  "/v1/tasks",
  "/v1/soko-bots/me",
  "/v1/tasks/schedules/assignees",
]);

export const previewTimingProbeEnabled = process.env.VERCEL_ENV === "preview";

export function recordProbeStatement() {
  const stage = probeScope.getStore()?.activeStage;
  if (stage) stage.statements++;
}

export function timeProbeStage<T>(
  stage: Stage,
  run: (finish: () => void) => Promise<T>,
) {
  const scope = probeScope.getStore();
  if (!scope) return run(() => {});

  const measurement = { milliseconds: 0, statements: 0 };
  scope.stages[stage] = measurement;
  const activeScope: ProbeScope = {
    stages: scope.stages,
    activeStage: measurement,
  };
  const started = performance.now();
  const finish = () => {
    if (!activeScope.activeStage) return;
    measurement.milliseconds = performance.now() - started;
    activeScope.activeStage = undefined;
  };
  return probeScope.run(activeScope, async () => {
    try {
      return await run(finish);
    } finally {
      finish();
    }
  });
}

export function timeProbeMiddleware<E extends Env>(
  stage: Stage,
  middleware: MiddlewareHandler<E>,
): MiddlewareHandler<E> {
  return (c, next) => {
    const scope = probeScope.getStore();
    if (!scope) return middleware(c, next);

    // Each measured middleware calls next after its own work is complete.
    return timeProbeStage(stage, async (finish) =>
      middleware(c, () => {
        finish();
        return probeScope.run(scope, next);
      }),
    );
  };
}

export function startMiddlewareTimingProbe(
  databaseUrl: string,
): MiddlewareHandler<{
  Variables: EvlogVariables["Variables"] & EnvVariables["Variables"];
}> {
  const databaseRegion =
    URL.parse(databaseUrl)?.hostname.match(
      /\.([a-z0-9-]+)\.(?:aws|azure)\.neon\.tech$/,
    )?.[1] ?? "unknown";
  const functionRegion = process.env.VERCEL_REGION ?? "unknown";
  return async (c, next) => {
    const cold = ++requestsOnInstance === 1;
    if (
      c.req.method !== "GET" ||
      !routes.has(c.req.path) ||
      c.req.header("x-core-middleware-timing") !== "1"
    ) {
      return next();
    }

    const scope: ProbeScope = { stages: {} };
    await probeScope.run(scope, next);
    const auth = c.get("authContext");
    const organization = auth?.actor === "user" && !!auth.organizationId;
    const workspace = !!c.get("workspaceContext");
    const stages = Object.entries(scope.stages);
    const middlewareMs = stages.reduce(
      (total, [stage, { milliseconds }]) =>
        stage === "handler" ? total : total + milliseconds,
      0,
    );
    c.get("log")?.set({
      middlewareTiming: {
        instanceId,
        cold,
        functionRegion,
        databaseRegion,
        organization,
        workspace,
        middlewareMs,
        stages: scope.stages,
      },
    });

    if (!organization || !c.res.ok) return;
    c.header(
      "Server-Timing",
      [
        ...stages.map(
          ([name, { milliseconds, statements }]) =>
            `${name};dur=${milliseconds.toFixed(3)};desc="${statements}"`,
        ),
        `middleware;dur=${middlewareMs.toFixed(3)}`,
        `instance;desc="${instanceId}"`,
        `cold;desc="${cold}"`,
        `function-region;desc="${functionRegion}"`,
        `db-region;desc="${databaseRegion}"`,
        `workspace-context;desc="${workspace}"`,
      ].join(", "),
      { append: true },
    );
  };
}
