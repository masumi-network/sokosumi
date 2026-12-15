import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { agentOrderBy } from "../agent.js";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const schemaPath = join(packageRoot, "prisma/schema.prisma");

function readSchema(): string {
  return readFileSync(schemaPath, "utf8");
}

function modelBlock(schema: string, modelName: string): string {
  const match = schema.match(
    new RegExp(`model ${modelName}\\s*\\{([\\s\\S]*?)\\n\\}`),
  );
  expect(match, `model ${modelName} in schema.prisma`).toBeTruthy();
  return match?.[1] ?? "";
}

describe("list and catalog performance indexes", () => {
  it("agentOrderBy uses denormalized jobCount without jobs._count", () => {
    expect(agentOrderBy).toEqual([{ jobCount: "desc" }, { createdAt: "desc" }]);
    expect(JSON.stringify(agentOrderBy)).not.toContain("_count");
  });

  it("schema.prisma declares TaskEvent, Job, and Agent list/catalog indexes", () => {
    const schema = readSchema();

    expect(modelBlock(schema, "TaskEvent")).toContain(
      "@@index([taskId, createdAt])",
    );
    expect(modelBlock(schema, "Job")).toContain(
      "@@index([workspaceId, createdAt(sort: Desc)])",
    );
    expect(modelBlock(schema, "Agent")).toContain("@@index([isShown, status])");
    expect(modelBlock(schema, "Agent")).toContain(
      "@@index([jobCount(sort: Desc), createdAt(sort: Desc), id(sort: Desc)])",
    );
    expect(modelBlock(schema, "Agent")).toContain("jobCount Int @default(0)");
  });
});
