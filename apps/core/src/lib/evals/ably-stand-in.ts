import type { Rest } from "ably";

/**
 * A local eval run's Ably: live chat updates land here instead of the real
 * Ably app, so a benchmark lane never reaches realtime.ably.net. Nobody
 * watches a local lane live, so nobody is ever "in front" and every publish
 * just lands. Only with EVAL_ABLY_STAND_IN=1, never on Vercel or production.
 */
export function evalAblyStandInOn(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    env.EVAL_ABLY_STAND_IN === "1" &&
    !env.VERCEL &&
    env.NODE_ENV !== "production"
  );
}

let published = 0;

/** How many messages the stand-in took in this process. */
export function evalAblyPublishes(): number {
  return published;
}

export function evalAblyStandIn(): Rest {
  const channel = {
    publish: async (...messages: unknown[]) => {
      published += Array.isArray(messages[0]) ? messages[0].length : 1;
    },
    status: async () => ({
      status: { occupancy: { metrics: { presenceMembers: 0 } } },
    }),
  };
  // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
  return {
    channels: { get: () => channel },
    batchPublish: async ({ channels }: { channels: string[] }) => {
      published += channels.length;
      return {
        successCount: channels.length,
        failureCount: 0,
        results: channels.map((name) => ({
          channel: name,
          messageId: `eval-${published}`,
        })),
      };
    },
    auth: {
      createTokenRequest: async () => {
        throw new Error("A local eval run issues no Ably tokens");
      },
    },
  } as unknown as Rest;
}
