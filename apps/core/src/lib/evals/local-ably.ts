/**
 * Ably stand-in for local eval runs. Realtime events only refresh open
 * browser tabs, and a local run has none, so a publish is accepted and
 * dropped, nobody is present on a channel, and push admin lists are empty.
 * Loaded in place of `ably` by the local-store hooks (install-local-blob.ts),
 * so no lane reaches Ably's servers.
 */

/** Every publish this process accepted, for tests. */
export const publishedLocally: { channel: string; name: unknown }[] = [];

function channel(name: string) {
  return {
    name,
    async publish(event: unknown, _data?: unknown) {
      publishedLocally.push({
        channel: name,
        name:
          typeof event === "object" && event !== null && "name" in event
            ? (event as { name: unknown }).name
            : event,
      });
    },
    async status() {
      return {
        channelId: name,
        status: {
          isActive: false,
          occupancy: {
            metrics: {
              connections: 0,
              presenceConnections: 0,
              presenceMembers: 0,
              presenceSubscribers: 0,
              publishers: 0,
              subscribers: 0,
            },
          },
        },
      };
    },
  };
}

function emptyPage() {
  return {
    items: [],
    hasNext: () => false,
    isLast: () => true,
    next: async () => null,
    first: async () => emptyPage(),
    current: async () => emptyPage(),
  };
}

export class Rest {
  readonly channels = { get: channel };

  /** One message set to many channels; every channel accepts it. */
  async batchPublish(spec: { channels: string[]; messages: unknown }) {
    for (const name of spec.channels)
      publishedLocally.push({ channel: name, name: "batch" });
    return {
      successCount: spec.channels.length,
      failureCount: 0,
      results: spec.channels.map((name) => ({
        channel: name,
        messageId: "local",
      })),
    };
  }
  readonly auth = {
    async createTokenRequest(params: { clientId?: string } = {}) {
      return {
        keyName: "local-evals.stand-in",
        clientId: params.clientId,
        timestamp: Date.now(),
        nonce: "local",
        mac: "local",
      };
    },
  };
  readonly push = {
    admin: {
      channelSubscriptions: {
        list: async () => emptyPage(),
        listChannels: async () => emptyPage(),
        save: async (subscription: unknown) => subscription,
        remove: async () => {},
        removeWhere: async () => {},
      },
      deviceRegistrations: {
        list: async () => emptyPage(),
        get: async () => {
          throw Object.assign(new Error("Device not found"), {
            statusCode: 404,
            code: 40400,
          });
        },
        save: async (device: unknown) => device,
        remove: async () => {},
        removeWhere: async () => {},
      },
      publish: async () => {},
    },
  };

  constructor(_options?: unknown) {}
}
