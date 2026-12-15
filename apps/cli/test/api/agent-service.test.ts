import assert from "node:assert/strict";
import { test } from "vitest";

import type { CoreHttpClient } from "../../src/api/http-client.js";
import {
  createAgentJob,
  fetchAgentInputSchema,
  fetchAgents,
} from "../../src/api/services/agent-service.js";

function createClient(response: unknown, calls: string[]): CoreHttpClient {
  return {
    get: async <T>(pathname: string) => {
      calls.push(pathname);
      return response as T;
    },
    post: async <T>() => undefined as T,
    put: async () => {
      throw new Error("Unexpected PUT");
    },
    delete: async () => {
      throw new Error("Unexpected DELETE");
    },
    patch: async <T>() => undefined as T,
  };
}

test("fetchAgents maps GET /v1/agents response data to typed agents", async () => {
  const calls: string[] = [];
  const result = await fetchAgents(
    createClient(
      {
        data: [
          {
            id: "agent-1",
            name: "Researcher",
            credits: 5,
            categories: [{ name: "research" }],
          },
          null,
        ],
        meta: { requestId: "request-1" },
      },
      calls,
    ),
  );

  assert.deepEqual(calls, ["/v1/agents?limit=100"]);
  assert.equal(result.agents.length, 2);
  assert.equal(result.agents[0]?.id, "agent-1");
  assert.equal(result.agents[0]?.credits, 5);
  assert.deepEqual(result.agents[0]?.tags, ["research"]);
  assert.equal(result.agents[1]?.id, null);
});

test("fetchAgents follows nextCursor so agents past the first page are listed", async () => {
  // Regression: Core pages GET /v1/agents (default 20); the CLI read page one only.
  const calls: string[] = [];
  const pages: Record<string, unknown> = {
    "/v1/agents?limit=100": {
      data: [{ id: "agent-1" }],
      meta: { pagination: { nextCursor: "agent-1" } },
    },
    "/v1/agents?limit=100&cursor=agent-1": {
      data: [{ id: "agent-2", kind: "x402" }],
      meta: { pagination: { nextCursor: null } },
    },
  };
  const client: CoreHttpClient = {
    ...createClient(undefined, calls),
    get: async <T>(pathname: string) => {
      calls.push(pathname);
      return pages[pathname] as T;
    },
  };

  const { agents } = await fetchAgents(client);

  assert.deepEqual(
    agents.map((agent) => agent.id),
    ["agent-1", "agent-2"],
  );
  assert.deepEqual(calls, Object.keys(pages));
});

test("fetchAgents stops when Core repeats a cursor", async () => {
  const calls: string[] = [];
  const client = createClient(
    { data: [{ id: "agent-1" }], meta: { pagination: { nextCursor: "c1" } } },
    calls,
  );

  await fetchAgents(client);

  assert.deepEqual(calls, [
    "/v1/agents?limit=100",
    "/v1/agents?limit=100&cursor=c1",
  ]);
});

test("fetchAgentInputSchema returns the Core schema payload", async () => {
  const calls: string[] = [];
  const schema = {
    input_groups: [{ input_data: [{ name: "query" }] }],
  };
  const result = await fetchAgentInputSchema(
    createClient({ data: schema }, calls),
    "agent/1",
  );

  assert.deepEqual(calls, ["/v1/agents/agent%2F1/input-schema"]);
  assert.deepEqual(result.schema, schema);
});

test("createAgentJob validates and posts the typed job payload", async () => {
  const calls: string[] = [];
  const client = createClient(
    {
      data: {
        id: "job-1",
        agentId: "agent-1",
        status: "PENDING",
      },
    },
    calls,
  );
  let body: unknown;
  client.post = async <T>(pathname: string, payload: unknown) => {
    calls.push(pathname);
    body = payload;
    return {
      data: {
        id: "job-1",
        agentId: "agent-1",
        status: "PENDING",
      },
    } as T;
  };

  const result = await createAgentJob(client, "agent-1", {
    inputSchema: { fields: [] },
    inputData: { query: "hello" },
    maxCredits: 8,
    name: "  Demo  ",
  });

  assert.deepEqual(calls, ["/v1/agents/agent-1/jobs"]);
  assert.deepEqual(body, {
    inputSchema: { fields: [] },
    inputData: { query: "hello" },
    maxCredits: 8,
    name: "Demo",
  });
  assert.equal(result.job.id, "job-1");
});
