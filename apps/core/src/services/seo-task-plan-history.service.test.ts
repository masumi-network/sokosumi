import { expect, it, vi } from "vitest";
import { serializableTransaction } from "@/lib/db/transaction";
import { isConfiguredSeoExecutor } from "@/lib/seo/analysis-executor-config";
import { requireSeoTaskAuditContext } from "./seo-task-audit-context";
import { readSeoTaskPlanHistory } from "./seo-task-plan-history.service";

vi.mock("@/lib/db/transaction");
vi.mock("@/lib/seo/analysis-executor-config");
vi.mock("./seo-task-audit-context");

it("returns personal history without consulting the organization's history store", async () => {
  const personal = {
    ownerId: "owner",
    organizationId: null,
    workspaceId: "workspace",
  };
  vi.mocked(isConfiguredSeoExecutor).mockReturnValue(true);
  vi.mocked(requireSeoTaskAuditContext).mockResolvedValue({
    task: { status: "RUNNING" },
    pageUrls: ["https://example.test/"],
  } as Awaited<ReturnType<typeof requireSeoTaskAuditContext>>);
  // Any attempt to query history will fail on this transaction double.
  vi.mocked(serializableTransaction).mockImplementation((read) =>
    read({} as Parameters<typeof read>[0]),
  );

  await expect(
    readSeoTaskPlanHistory(
      { actor: "coworker", coworkerId: "executor", vendorId: "vendor" },
      "task",
      personal,
    ),
  ).resolves.toEqual({
    version: 1,
    taskId: "task",
    siteKey: "example.test",
    previousPlan: null,
    impactVerdicts: [],
  });
});
