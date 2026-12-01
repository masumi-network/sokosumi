import type {
  JobWithListSummaryRelations,
  JobWithSokosumiStatus,
  SharedDb,
} from "@sokosumi/database";
import { describe, expect, it } from "vitest";

import {
  readWorkspaceMoveTaskResponse,
  withTaskResponseJobs,
} from "@/helpers/task-job-projection";
import type { NetworkScope } from "@/lib/db/network-scope";
import { jobSchema, jobSummarySchema } from "@/schemas/job.schema";
import { flattenJob, serializeJobDetails } from "./job";

const person = (id: string) => ({ id, name: id, image: null });
const workspace = {
  id: "25600000-0000-4000-8000-000000000001",
  organizationId: null,
  organization: null,
};

/** A Job row as the loaders return it, with only what the mappers read. */
function jobRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "job_1",
    network: "mainnet" as const,
    agentJobId: "seller-job",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    completedAt: null,
    agentId: "agent_1",
    ownerId: "user_owner",
    owner: person("user_owner"),
    creatorUserId: "user_owner",
    creatorUser: person("user_owner"),
    creatorCoworkerId: null,
    creatorCoworker: null,
    creatorSokoBotId: null,
    creatorSokoBot: null,
    organizationId: null,
    organization: null,
    projectId: null,
    taskId: null,
    name: "Job",
    jobType: "FREE",
    status: "started",
    credits: 0,
    purchase: null,
    result: null,
    resultHash: null,
    input: null,
    inputHash: null,
    inputSchema: null,
    jobStatusSettled: false,
    agent: { id: "agent_1", name: "Agent" },
    events: [],
    workspace,
    ...overrides,
  };
}

describe.each([
  [
    "flattenJob",
    (row: object) =>
      flattenJob(row as JobWithListSummaryRelations & { network: "mainnet" }),
  ],
  [
    "serializeJobDetails",
    (row: object) =>
      serializeJobDetails(row as JobWithSokosumiStatus, "mainnet"),
  ],
])("%s Owner and Creator", (_name, serialize) => {
  it("names the Owner a Coworker made the Job for, and the Coworker as Creator", () => {
    const result = serialize(
      jobRow({
        creatorUserId: null,
        creatorUser: null,
        creatorCoworkerId: "cow_1",
        creatorCoworker: {
          id: "cow_1",
          name: "Cow",
          image: null,
          slug: "cow",
          vendorId: "vendor_1",
        },
      }),
    );

    expect(result).toMatchObject({
      ownerId: "user_owner",
      owner: { id: "user_owner" },
      creator: { type: "coworker", id: "cow_1" },
    });
  });

  it("returns a null Owner and Creator once the person who made it is deleted", () => {
    const result = serialize(
      jobRow({
        ownerId: null,
        owner: null,
        creatorUserId: null,
        creatorUser: null,
      }),
    );

    expect(result).toMatchObject({
      ownerId: null,
      owner: null,
      userId: null,
      user: null,
      creator: null,
    });
  });
});

describe.each(["mainnet", "preprod"] as const)("Job Network %s", (network) => {
  it("retains the owning Network through both serializers and wire schemas", () => {
    const row: object = jobRow({ network, result: `${network} result` });
    const summary = flattenJob(
      row as JobWithListSummaryRelations & { network: typeof network },
    );
    const detail = serializeJobDetails(row as JobWithSokosumiStatus, network);
    expect(summary.network).toBe(network);
    expect(detail.network).toBe(network);
    expect(jobSummarySchema.parse(summary).network).toBe(network);
    expect(jobSchema.parse(detail).network).toBe(network);
  });
});

describe.each([jobSchema, jobSummarySchema])(
  "Job Network compatibility",
  (schema) => {
    it("accepts legacy absence and rejects unknown or null Network values", () => {
      const row: object = jobRow();
      const { network: _network, ...legacy } = serializeJobDetails(
        row as JobWithSokosumiStatus,
        "mainnet",
      );
      expect(schema.safeParse(legacy).success).toBe(true);
      for (const network of ["Mainnet", "other", null]) {
        expect(schema.safeParse({ ...legacy, network }).success).toBe(false);
      }
    });
  },
);

it("preserves a Task row without loaded Jobs", async () => {
  const task = {
    id: "task_without_jobs",
    workspaceId: workspace.id,
    projectId: null,
    archivedAt: null,
  };
  const scope = { network: "mainnet" } as NetworkScope;

  expect(await withTaskResponseJobs(task, scope)).toBe(task);
  expect(
    await readWorkspaceMoveTaskResponse(
      scope,
      {} as SharedDb,
      task.id,
      async () => task,
    ),
  ).toBe(task);
  expect(task).not.toHaveProperty("jobs");
});
