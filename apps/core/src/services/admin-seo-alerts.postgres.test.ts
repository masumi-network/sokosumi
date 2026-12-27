import { randomUUID } from "node:crypto";
import {
  configureSqlTables,
  netTable,
  sharedTable,
} from "@sokosumi/database/sql-tables";
import { seoFullAuditPrice } from "@sokosumi/utils";
import { expect, it, onTestFinished } from "vitest";
import { SEO_PRICE_PENDING_COMMENTS } from "@/helpers/admin-seo-billing";
import prisma from "@/lib/db/prisma";
import { seoPlanExperiment } from "@/lib/seo/experiment";
import { SEO_LIGHT_AUDIT_PRICE } from "@/schemas/seo-audit-price.schema";
import { linkFixtureEvents } from "@/test/charge-link";
import {
  markAdminSeoAlertHandled,
  reopenAdminSeoAlert,
} from "./admin-seo-alert-handled";
import {
  listAdminSeoAlerts,
  readAdminSeoTimeline,
  readSeoRun,
} from "./admin-seo-alerts";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
// Scratch tables keep the all-workspace dashboard test independent of rows created by parallel suites.
it.skipIf(!enabled)(
  "deduplicates runs, counts only real page exceptions and distinguishes consent, evidence, and unknowns",
  async () => {
    const schemaPrefix = `seo_alerts_${randomUUID().replaceAll("-", "")}`;
    const sharedSchema = `${schemaPrefix}_shared`;
    const mainnetSchema = `${schemaPrefix}_mainnet`;
    onTestFinished(
      configureSqlTables({
        shared: sharedSchema,
        mainnet: mainnetSchema,
        preprod: `${schemaPrefix}_preprod`,
        preprodOn: false,
      }),
    );
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE SCHEMA "${sharedSchema}"`);
      await tx.$executeRawUnsafe(`CREATE SCHEMA "${mainnetSchema}"`);
      // The transaction-local path keeps the fixture setup and its bare table names inside the scratch schema.
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${sharedSchema}"`);
      const alerts = async (
        query: Parameters<typeof listAdminSeoAlerts>[0],
      ) => {
        await tx.$executeRaw`SAVEPOINT seo_alerts_read`;
        try {
          await tx.$executeRaw`SET LOCAL search_path TO pg_catalog`;
          return await listAdminSeoAlerts(query, tx);
        } finally {
          // The savepoint restores the fixture path even if PostgreSQL aborted the read.
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT seo_alerts_read`;
          await tx.$executeRaw`RELEASE SAVEPOINT seo_alerts_read`;
        }
      };
      await tx.$executeRaw`CREATE TABLE ${sharedTable("taskEvent")} ("taskId" text, status text, "coworkerId" text, "createdAt" timestamp, id text, comment text, "userId" text, "sokoBotId" uuid, "transactionId" text, cents bigint, network text)`;
      await tx.$executeRaw`CREATE TABLE ${netTable("mainnet", "Transaction")} (id text, amount bigint)`;
      await tx.$executeRaw`CREATE TABLE ${netTable("mainnet", "task_event_charge")} ("taskEventId" text, network text, "transactionId" text)`;
      for (const ddl of [
        'project_seo_analysis(id uuid, "auditId" uuid, "projectId" uuid, "requestedBy" text, request jsonb, status text, "taskId" text, kind text, "createdAt" timestamp, "updatedAt" timestamp, "failureReason" text)',
        'seo_audit(id uuid, "workspaceId" uuid, "deletedAt" timestamp, "archivedAt" timestamp, name text, "projectId" uuid)',
        'workspace(id uuid, "userId" text, "organizationId" text)',
        "organization(id text, slug text, name text)",
        '"user"(id text, name text, email text)',
        'project(id uuid, "workspaceId" uuid, name text, "websiteUrl" text)',
        'task_file("taskId" text, "uploadedByCoworkerId" text, name text, "mimeType" text, "fileUrl" text, size bigint, status text)',
        'task(id text, "assigneeId" text, status text, "updatedAt" timestamp, name text, "workspaceId" uuid, "projectId" uuid, visibility text, "archivedAt" timestamp, "ownerId" text)',
        'seo_alert_handled("alertId" uuid PRIMARY KEY, "runId" uuid NOT NULL, reasons text[], note text, "handledBy" text NOT NULL, "createdAt" timestamp DEFAULT now(), "updatedAt" timestamp DEFAULT now(), "handledAt" timestamp DEFAULT now())',
        'seo_connection("workspaceId" uuid, "userId" text, provider text, status text, id uuid DEFAULT gen_random_uuid(), "updatedAt" timestamp DEFAULT now())',
        'project_seo_observation(id uuid, "auditId" uuid, "projectId" uuid, "sourceTaskId" text, source text, kind text, "ownerId" text, payload jsonb, "pageIds" uuid[], "createdAt" timestamp, "checkSummary" jsonb)',
      ])
        await tx.$executeRawUnsafe(`CREATE TABLE ${ddl}`);
      const workspace = "00000000-0000-4000-8000-000000000001";
      await tx.$executeRaw`INSERT INTO workspace VALUES (${workspace}::uuid,NULL,'org')`;
      await tx.$executeRaw`INSERT INTO organization VALUES ('org','audit-ops','Audit Ops')`;
      const id = (n: number) =>
        `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
      // 1 has an older failure followed by a successful result. 6 also recovered, without alerts.
      for (const [run, audit, status, request] of [
        [1, 1, "failed", {}],
        [
          2,
          1,
          "completed",
          {
            pageUrls: [
              "https://example.test/a",
              "https://example.test/b",
              "https://example.test/c",
            ],
          },
        ],
        [3, 2, "completed", { searchConsoleAccess: null }],
        [4, 3, "completed", {}],
        [
          5,
          4,
          "completed",
          { searchConsoleAccess: { propertyId: "private-property" } },
        ],
        [6, 5, "dispatched", {}],
        [7, 6, "failed", {}],
        [8, 6, "completed", {}],
        [9, 7, "completed", {}],
        [10, 8, "completed", {}],
        [12, 10, "failed", {}],
        [11, 9, "completed", { pageUrls: ["https://example.test/only"] }],
      ] as const) {
        const user = `owner${audit}`;
        await tx.$executeRaw`INSERT INTO project_seo_analysis VALUES(${id(run + 20)}::uuid,${id(audit)}::uuid,NULL,${user},${JSON.stringify(request)}::jsonb,${status},${String(run)},'audit_full',timestamp '2026-10-01'+make_interval(days=>${run}::int),timestamp '2026-10-01'+make_interval(days=>${run}::int))`;
      }
      for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
        await tx.$executeRaw`INSERT INTO seo_audit VALUES (${id(n)}::uuid,${workspace}::uuid,NULL)`;
      await tx.$executeRaw`INSERT INTO task VALUES ('6','worker','FAILED',timestamp '2026-10-07')`;
      await tx.$executeRaw`INSERT INTO "taskEvent" VALUES ('6','FAILED','worker',timezone('UTC',now()),'event','sandbox timed out')`;
      await tx.$executeRaw`UPDATE task SET name='Shop audit' WHERE id='6'`;
      // Audit 1 names its site through its Project; the run row has no Project of its own.
      await tx.$executeRaw`INSERT INTO project VALUES (${id(70)}::uuid,${workspace}::uuid,'Shop project','https://shop.test')`;
      await tx.$executeRaw`UPDATE seo_audit SET name='Shop audit 1', "projectId"=${id(70)}::uuid WHERE id=${id(1)}::uuid`;
      await tx.$executeRaw`INSERT INTO "user" VALUES ('owner1','Ada','ada@shop.test'),('owner6','Bo','bo@shop.test')`;
      const payload = {
        pageUrls: ["https://example.test/a"],
        notes: [
          "Page not audited: https://example.test/b (the page Run failed: stack SECRET)",
          "Page not audited: https://example.test/b (the page Run failed: duplicate)",
          "Page not audited: https://example.test/c (budget exhausted)",
          "Page not audited: https://unapproved.test/ (the page Run failed: fabricated)",
        ],
      };
      await tx.$executeRaw`INSERT INTO project_seo_observation VALUES(${id(50)}::uuid,${id(1)}::uuid,NULL,'2','seo_coworker','audit_full',NULL,${JSON.stringify(payload)}::jsonb,ARRAY[${id(51)}::uuid],timestamp '2026-10-02')`;
      // Google returned unknown on every URL; this is not a disconnection.
      await tx.$executeRaw`INSERT INTO project_seo_observation VALUES(${id(52)}::uuid,${id(3)}::uuid,NULL,'4','search_console','index_inspection','owner3','{"providerAnsweredAll":true,"receipt":{"status":"unavailable"}}',NULL,timestamp '2026-10-04')`;
      await tx.$executeRaw`INSERT INTO project_seo_observation VALUES(${id(53)}::uuid,${id(7)}::uuid,NULL,'9','search_console','index_inspection','owner7','{"receipt":{"status":"not_connected"}}',NULL,timestamp '2026-10-09')`;
      await tx.$executeRaw`INSERT INTO project_seo_observation VALUES(${id(54)}::uuid,${id(8)}::uuid,NULL,'10','seo_coworker','audit_full',NULL,'{"pageRunFailures":1,"specialistFailures":["seasonal","exploration","searchInvestigation","speedPages","editorialGemini","editorialCodex","editorialValidation"],"sourceFailures":["webRiskNotRun","webRiskFailed","lighthouseFailed"]}',ARRAY[${id(61)}::uuid,${id(62)}::uuid,${id(63)}::uuid,${id(64)}::uuid],timestamp '2026-10-10')`;
      await tx.$executeRaw`INSERT INTO project_seo_observation VALUES(${id(55)}::uuid,${id(9)}::uuid,NULL,'11','seo_coworker','audit_full',NULL,'{"pageRunFailures":0,"sourceFailures":"webRiskNotRun","notes":["Page not audited: https://example.test/only (the page Run failed: forged)"]}',ARRAY[${id(65)}::uuid],timestamp '2026-10-11')`;
      // A report with no other fault: a source that gave no answer is its only reason.
      await tx.$executeRaw`INSERT INTO project_seo_observation VALUES(${id(57)}::uuid,${id(3)}::uuid,NULL,'4','seo_coworker','audit_full',NULL,'{"sourceFailures":["lighthouseFailed"]}',ARRAY[${id(66)}::uuid],timestamp '2026-10-04')`;
      await tx.$executeRaw`UPDATE project_seo_analysis SET "failureReason"='The source report or its current authority could not be validated' WHERE "taskId"='12'`;
      await tx.$executeRaw`INSERT INTO project_seo_observation VALUES(${id(56)}::uuid,${id(4)}::uuid,NULL,'5','search_console','index_inspection','owner4','{"receipt":{"status":"needs_property"}}',NULL,timestamp '2026-10-05')`;
      // Autovacuum cannot see the fixture tables created inside this transaction. Give the planner their row counts
      // before the dashboard reads so PostgreSQL can choose a plan for these small tables.
      await tx.$executeRaw`ANALYZE project_seo_analysis, seo_audit, workspace,
        organization, "user", project, task, ${sharedTable("taskEvent")}, ${netTable("mainnet", "Transaction")},
        seo_connection, project_seo_observation`;
      const beforeDisconnect = await alerts({ period: "all", page: 1 });
      await tx.$executeRaw`INSERT INTO seo_connection ("workspaceId","userId",provider,status) VALUES (${workspace}::uuid,'owner2','search_console','NEEDS_RECONNECT'),(${workspace}::uuid,'owner4','search_console','NEEDS_RECONNECT'),(${workspace}::uuid,'owner4','ga4','DISCONNECTED'),(${workspace}::uuid,'owner6','ga4','NEEDS_RECONNECT'),(${workspace}::uuid,'unrelated','ga4','NEEDS_RECONNECT')`;
      const report = await alerts({ period: "all", page: 1 });
      expect(report).toMatchObject({
        total: 8,
        critical: 2,
        warning: 5,
        info: 1,
      });
      expect(report.items.find((row) => row.id === id(10))?.reasons).toEqual([
        "reportRejected",
      ]);
      // A connection change adds its current state to the alert, nothing else.
      const withoutConnection = (items: typeof report.items) =>
        items.map(({ searchConsole: _, ...row }) => row);
      expect(withoutConnection(report.items)).toEqual(
        withoutConnection(beforeDisconnect.items),
      );
      expect(
        beforeDisconnect.items.find((row) => row.id === id(2))?.searchConsole,
      ).toBeNull();
      expect(
        report.items.find((row) => row.id === id(2))?.searchConsole?.status,
      ).toBe("NEEDS_RECONNECT");
      const connections = await alerts({
        period: "all",
        page: 1,
        view: "connections",
      });
      expect(connections).toMatchObject({
        connectionTotal: 4,
        reconnect: 3,
        items: [],
      });
      expect(connections.connections).toHaveLength(4);
      // Default order is status descending; ascending must bring DISCONNECTED first.
      const statusOrder = async (order: "asc" | "desc") =>
        (
          await alerts({
            period: "all",
            page: 1,
            view: "connections",
            sort: "status",
            order,
          })
        ).connections.map((row) => row.status);
      expect(await statusOrder("asc")).toEqual([
        "DISCONNECTED",
        "NEEDS_RECONNECT",
        "NEEDS_RECONNECT",
        "NEEDS_RECONNECT",
      ]);
      expect((await statusOrder("desc"))[0]).toBe("NEEDS_RECONNECT");
      expect(
        connections.connections.find((row) => row.userId === "owner6"),
      ).toMatchObject({
        provider: "ga4",
        status: "NEEDS_RECONNECT",
        workspaceId: workspace,
        workspaceOrganizationSlug: "audit-ops",
        workspaceName: "Audit Ops",
        userName: "Bo",
        userEmail: "bo@shop.test",
        auditCount: 1,
      });
      expect(report.items[0]?.severity).toBe("critical");
      expect(report.items.find((row) => row.id === id(4))).toMatchObject({
        auditId: id(4),
        workspaceId: workspace,
        workspaceOrganizationSlug: "audit-ops",
      });
      expect(report.items.find((row) => row.id === id(1))).toMatchObject({
        reasons: ["pageException", "pageFailureRate"],
        failedPages: 1,
        attemptedPages: 2,
        // Only the approved URL whose note carries the worker prefix; no note text.
        failedPageUrls: ["https://example.test/b"],
        auditName: "Shop audit 1",
        siteUrl: "https://shop.test",
        workspaceName: "Audit Ops",
        requesterId: "owner1",
        requesterName: "Ada",
        requesterEmail: "ada@shop.test",
      });
      expect(report.items.find((row) => row.id === id(5))).toMatchObject({
        taskName: "Shop audit",
        taskStatus: "FAILED",
        workerMessage: "sandbox timed out",
      });
      expect(report.items.find((row) => row.id === id(10))?.failureReason).toBe(
        "The source report or its current authority could not be validated",
      );
      expect(report.items.find((row) => row.id === id(2))?.reasons).toEqual([
        "gscSkipped",
      ]);
      expect(report.items.find((row) => row.id === id(4))?.reasons).toEqual([
        "gscProperty",
      ]);
      expect(report.items.find((row) => row.id === id(5))?.reasons).toEqual([
        "workerFailed",
      ]);
      expect(report.items.find((row) => row.id === id(7))?.reasons).toEqual([
        "gscDisconnected",
      ]);
      expect(report.items.find((row) => row.id === id(8))).toMatchObject({
        reasons: [
          "pageException",
          "seasonalFailed",
          "explorationFailed",
          "investigationFailed",
          "speedPagesFailed",
          "editorialGemini",
          "editorialCodex",
          "editorialValidation",
          "webRiskNotRun",
          "webRiskFailed",
          "lighthouseFailed",
        ],
        failedPages: 1,
        attemptedPages: 5,
      });
      expect(report.items.find((row) => row.id === id(3))).toMatchObject({
        severity: "warning",
        reasons: ["lighthouseFailed"],
      });
      // Neither a forged note nor a source code outside an array gives an alert.
      expect(report.items.some((row) => row.id === id(9))).toBe(false);
      // Worker note text, forged or unapproved URLs and the consent property stay in SQL.
      expect(JSON.stringify(report)).not.toMatch(
        /SECRET|duplicate|fabricated|forged|unapproved|private-property|example\.test\/(?:a|c|only)/,
      );
      // The severity tile narrows the rows only; the tile counts stay whole.
      const critical = await alerts({
        period: "all",
        page: 1,
        severity: "critical",
      });
      expect(critical).toMatchObject({
        total: 8,
        critical: 2,
        warning: 5,
        info: 1,
      });
      expect(critical.items.map((row) => row.severity)).toEqual([
        "critical",
        "critical",
      ]);
      const oldestFirst = await alerts({
        period: "all",
        page: 1,
        sort: "at",
        order: "asc",
      });
      const times = oldestFirst.items.map((row) => Date.parse(String(row.at)));
      expect(times).toEqual([...times].sort((a, b) => a - b));
      const mildFirst = await alerts({
        period: "all",
        page: 1,
        sort: "severity",
        order: "asc",
      });
      expect(mildFirst.items[0]?.severity).toBe("info");
      expect(mildFirst.items.at(-1)?.severity).toBe("critical");
      // A delayed worker start, paused Task or unrelated actor does not prove overdue execution.
      for (const [n, status, who, minutes] of [
        [20, "RUNNING", "worker", 121],
        [21, "RUNNING", "worker", 119],
        [22, "OUT_OF_CREDITS", "worker", 500],
        [23, "RUNNING", "other", 500],
        [24, "QUEUED", "worker", 500],
        [25, "INPUT_REQUIRED", "worker", 500],
      ] as const) {
        await tx.$executeRaw`INSERT INTO seo_audit VALUES (${id(n)}::uuid,${workspace}::uuid,NULL)`;
        await tx.$executeRaw`INSERT INTO project_seo_analysis VALUES (${id(200 + n)}::uuid,${id(n)}::uuid,NULL,'owner','{}','completed',NULL,'audit_full',timestamp '2026-01-01',timestamp '2026-01-01',NULL)`;
        await tx.$executeRaw`INSERT INTO project_seo_analysis VALUES (${id(250 + n)}::uuid,${id(n)}::uuid,NULL,'owner','{}','requested',${"active" + n},'audit_full',timestamp '2026-02-01',timestamp '2026-02-01',NULL)`;
        await tx.$executeRaw`INSERT INTO task VALUES (${"active" + n},'worker',${status},timezone('UTC',now()))`;
        await tx.$executeRaw`INSERT INTO "taskEvent" VALUES (${"active" + n},'RUNNING',${who},timezone('UTC',now())-make_interval(mins=>${minutes}::int),'running')`;
      }
      const overdue = (await alerts({ period: "30", page: 1 })).items.filter(
        (r) => r.reasons.includes("workerOverdue"),
      );
      expect(overdue.map((r) => r.id)).toEqual([id(20)]);
      // A run with no result yet replaces nothing: an older failure stays next to the overdue run.
      await tx.$executeRaw`UPDATE project_seo_analysis SET status='failed' WHERE id=${id(220)}::uuid`;
      const stuck = (await alerts({ period: "all", page: 1 })).items.find(
        (r) => r.id === id(20),
      );
      expect(stuck?.runs.map((r) => r.reasons)).toEqual([
        ["workerOverdue"],
        ["auditFailed"],
      ]);
      expect(stuck?.severity).toBe("critical");
      // Each run keeps its own id whatever its place, so a newer run never changes an older run's notification key.
      expect(stuck?.runs.map((r) => r.id)).toEqual([id(270), id(220)]);
      // Its newest event is fresh but its critical run is old: a fresher critical run of audit 10 lists first.
      const byDefault = (await alerts({ period: "all", page: 1 })).items.map(
        (r) => r.id,
      );
      expect(byDefault.indexOf(id(10))).toBeLessThan(byDefault.indexOf(id(20)));
      await tx.$executeRaw`UPDATE project_seo_analysis SET status='completed' WHERE id=${id(220)}::uuid`;
      await tx.$executeRaw`INSERT INTO project_seo_observation VALUES(${id(87)}::uuid,${id(20)}::uuid,NULL,'active20','seo_coworker','audit_full',NULL,'{}',ARRAY[${id(81)}::uuid],timezone('UTC',now()))`;
      expect(
        (await alerts({ period: "all", page: 1 })).items.some(
          (r) => r.id === id(20),
        ),
      ).toBe(false);

      // The first metered run has no previous report. Only the assigned worker may signal pending receipts.
      const pending =
        "The audit finished. Its final price is pending while we verify the cost receipts. No credits have been charged.";
      const price = {
        kind: "cost_plus",
        version: 1,
        minimumCredits: 750,
        markupPercent: 50,
      };
      const fullAuditBillingContext = {
        ownerId: "owner",
        workspaceId: workspace,
        organizationId: null,
        projectId: null,
        coworkerId: "worker",
      };
      for (const n of [31, 32, 33, 34, 35]) {
        await tx.$executeRaw`INSERT INTO seo_audit VALUES (${id(n)}::uuid,${workspace}::uuid,NULL)`;
        await tx.$executeRaw`INSERT INTO project_seo_analysis VALUES (${id(300 + n)}::uuid,${id(n)}::uuid,NULL,'owner',${JSON.stringify(n === 35 ? {} : { price, fullAuditBillingContext })}::jsonb,'requested',${"metered" + n},'audit_full',timezone('UTC',now()),timezone('UTC',now()),NULL)`;
        await tx.$executeRaw`INSERT INTO task VALUES (${"metered" + n},'worker','RUNNING',timezone('UTC',now()))`;
      }
      for (const [n, coworker, user, text] of [
        [31, "worker", null, pending],
        [32, null, "user", pending],
        [33, "different", null, pending],
        [34, "worker", null, pending + " injected price"],
        [35, "worker", null, pending],
      ] as const) {
        await tx.$executeRaw`INSERT INTO "taskEvent" ("taskId","coworkerId","userId",comment,"createdAt",id) VALUES (${"metered" + n},${coworker},${user},${text},timezone('UTC',now()),'comment')`;
      }
      await tx.$executeRaw`UPDATE task SET "assigneeId"='different' WHERE id='metered33'`;
      const pricing = (await alerts({ period: "30", page: 1 })).items.filter(
        (r) => r.reasons.some((reason) => reason === "priceReceiptPending"),
      );
      expect(pricing.map((r) => r.taskId)).toEqual(["metered31"]);
      for (const variant of SEO_PRICE_PENDING_COMMENTS) {
        await tx.$executeRaw`UPDATE "taskEvent" SET comment=${variant} WHERE "taskId"='metered31' AND id='comment'`;
        const matched = (await alerts({ period: "30", page: 1 })).items.filter(
          (r) => r.reasons.some((reason) => reason === "priceReceiptPending"),
        );
        expect(matched.map((r) => r.taskId)).toEqual(["metered31"]);
      }
      await tx.$executeRaw`UPDATE "taskEvent" SET comment=${pending} WHERE "taskId"='metered31' AND id='comment'`;
      const billing = async () =>
        alerts({ period: "30", page: 1, view: "billing" });
      const first = await billing();
      expect(first).toMatchObject({ billingTotal: 4, pricingAttention: 1 });
      expect(
        first.billing.find((row) => row.taskId === "metered31"),
      ).toMatchObject({
        status: "receiptsPending",
        approvedMaxCredits: null,
        cost: null,
        chargedCredits: null,
      });
      expect(
        first.billing.find((row) => row.taskId === "metered32")?.status,
      ).toBe("inProgress");
      const cost = {
        version: 1,
        gatewayMicroUsd: 1500000,
        directModelMicroUsd: 2200000,
        dataForSeoMicroUsd: 2299986,
        otherApiMicroUsd: 14,
      };
      await tx.$executeRaw`UPDATE project_seo_analysis SET request=request || jsonb_build_object('pendingFullAuditCost',${JSON.stringify(cost)}::jsonb,'limits','{"usd":2.299986}'::jsonb) WHERE "taskId"='metered31'`;
      const byCustomer = await alerts({
        period: "30",
        page: 1,
        view: "billing",
        sort: "customer",
        order: "asc",
      });
      expect(byCustomer.billing).toHaveLength(4);
      const incident = async (taskId: string) =>
        (await alerts({ period: "30", page: 1 })).items.find(
          (row) => row.taskId === taskId,
        );
      await tx.$executeRaw`UPDATE task SET status='OUT_OF_CREDITS' WHERE id='metered31'`;
      // A charge from before the link: its column alone is no charge.
      await tx.$executeRaw`INSERT INTO ${netTable("mainnet", "Transaction")} VALUES ('unlinked-debit',-9000000000000)`;
      await tx.$executeRaw`INSERT INTO "taskEvent" ("taskId",status,"coworkerId","transactionId",cents,"createdAt",id) VALUES ('metered31','OUT_OF_CREDITS','worker','unlinked-debit',9000000000000,timezone('UTC',now()),'paused')`;
      expect(
        (await billing()).billing.find((row) => row.taskId === "metered31"),
      ).toMatchObject({
        status: "needsCredits",
        attemptedCredits: 900,
        chargedCredits: null,
        cost,
      });
      // The cost sort adds the four cost parts in SQL. A run with no verified
      // cost stays last in both directions.
      for (const order of ["asc", "desc"] as const) {
        const rows = (
          await alerts({
            period: "30",
            page: 1,
            view: "billing",
            sort: "cost",
            order,
          })
        ).billing;
        expect(rows.map((row) => row.cost !== null)).toEqual([
          true,
          false,
          false,
          false,
        ]);
        expect(rows[0]?.taskId).toBe("metered31");
      }
      await tx.$executeRaw`UPDATE task SET status='CREDITS_TOPPED_UP' WHERE id='metered31'`;
      expect(
        (await billing()).billing.find((row) => row.taskId === "metered31"),
      ).toMatchObject({ status: "retrying", chargedCredits: null });
      await tx.$executeRaw`UPDATE task SET status='CANCELED' WHERE id='metered31'`;
      expect(
        (await billing()).billing.find((row) => row.taskId === "metered31"),
      ).toMatchObject({
        status: "abandoned",
        attemptedCredits: 900,
        chargedCredits: null,
        cost,
        dataBudgetUsd: 2.299986,
      });
      expect(await incident("metered31")).toMatchObject({
        severity: "warning",
        reasons: ["priceUnpaid"],
      });
      await tx.$executeRaw`UPDATE project_seo_analysis SET request=jsonb_set(request,'{limits,usd}','2.299985') WHERE "taskId"='metered31'`;
      expect((await incident("metered31"))?.reasons).toContain(
        "dataBudgetExceeded",
      );
      await tx.$executeRaw`UPDATE project_seo_analysis SET request=request - 'pendingFullAuditCost' - 'limits' WHERE "taskId"='metered31'`;
      await tx.$executeRaw`UPDATE project_seo_analysis SET request=request || jsonb_build_object('fullAuditCost',${JSON.stringify(cost)}::jsonb) WHERE "taskId" IN ('metered31','metered32')`;
      await tx.$executeRaw`UPDATE task SET status='COMPLETED' WHERE id IN ('metered31','metered32')`;
      await tx.$executeRaw`INSERT INTO ${netTable("mainnet", "Transaction")} VALUES ('real-debit',-9000000000000)`;
      await tx.$executeRaw`INSERT INTO "taskEvent" ("taskId",status,"coworkerId",network,cents,"createdAt",id) VALUES ('metered31','COMPLETED','worker','mainnet',9000000000000,timezone('UTC',now()),'settled'),('metered32','COMPLETED','different',NULL,12000000000000,timezone('UTC',now()),'untrusted')`;
      await linkFixtureEvents(tx, [["settled", "real-debit"]]);
      const recovery = {
        version: 1,
        brightData: { succeeded: 1, failed: 1, skipped: 0 },
        archive: { succeeded: 0, failed: 1, skipped: 0 },
        unresolved: 1,
        limitSkipped: 0,
        failures: [{ url: "https://shop.test/blocked", reason: "unresolved" }],
      };
      await tx.$executeRaw`UPDATE project_seo_analysis SET request=request || jsonb_build_object('fullAuditRecovery',${JSON.stringify(recovery)}::jsonb) WHERE "taskId"='metered31'`;
      const timeline = {
        spans: [
          { step: "vendor", page: 8, startMs: 100, endMs: 185, records: 2 },
        ],
        omitted: 0,
      };
      const detail = { version: 1, models: [], steps: [], dataForSeo: [] };
      await tx.$executeRaw`UPDATE project_seo_analysis SET request=request || jsonb_build_object('fullAuditCostDetail',${JSON.stringify({ ...detail, timeline })}::jsonb) WHERE "taskId"='metered31'`;
      const done = await billing();
      const saved = done.billing.find((row) => row.taskId === "metered31")!;
      expect(saved.hasTimeline).toBe(true);
      expect(saved.costDetail).toEqual(detail);
      expect(await readAdminSeoTimeline(saved.id, tx)).toEqual(timeline);
      expect((await readSeoRun(saved.id, tx))?.artifactAccess).toBe(false);
      await tx.$executeRaw`UPDATE task SET "workspaceId"=${workspace}::uuid, visibility='PUBLIC' WHERE id='metered31'`;
      expect((await readSeoRun(saved.id, tx))?.artifactAccess).toBe(true);
      await tx.$executeRaw`INSERT INTO task_file VALUES ('metered31','worker','seo-report-metered31.data.json','application/json','stored',500,'READY'), ('metered31','other','seo-report-metered31.pdf','application/pdf','stored',123,'READY')`;
      expect(
        (await billing()).billing.find((row) => row.taskId === "metered31")
          ?.reportFormats,
      ).toEqual(["json"]);
      await tx.$executeRaw`SAVEPOINT recheck`;
      const recheck = {
        baselineId: id(310),
        baselineAt: "2026-10-01T00:00:00.000Z",
        actions: { passed: 1, partial: 2, stillOpen: 3, unverified: 4 },
        findings: { passed: 5, stillOpen: 6, unverified: 7 },
      };
      const stored = JSON.stringify({ recheck: { ...recheck, indices: [1] } });
      await tx.$executeRaw`UPDATE task SET "ownerId"='owner' WHERE id='metered31'`;
      await tx.$executeRaw`UPDATE project_seo_analysis SET status='completed' WHERE "taskId"='metered31'`;
      const readRecheck = async () =>
        (await billing()).billing.find((row) => row.taskId === "metered31")
          ?.recheck;
      // The same task on another audit, a private snapshot and another task's report cannot explain this charge.
      await tx.$executeRaw`INSERT INTO project_seo_observation VALUES
        (${id(312)}::uuid,${id(32)}::uuid,NULL,'metered31','seo_coworker','audit_full',NULL,'{}','{}',now(),${stored}::jsonb),
        (${id(313)}::uuid,${id(31)}::uuid,NULL,'metered31','seo_coworker','audit_full','owner','{}','{}',now(),${stored}::jsonb),
        (${id(314)}::uuid,${id(31)}::uuid,NULL,'other','seo_coworker','audit_full',NULL,'{}','{}',now(),${stored}::jsonb)`;
      expect(await readRecheck()).toBeUndefined();
      await tx.$executeRaw`INSERT INTO project_seo_observation VALUES
        (${id(315)}::uuid,${id(31)}::uuid,NULL,'metered31','seo_coworker','audit_full',NULL,'{}','{}',now(),${stored}::jsonb)`;
      expect(await readRecheck()).toEqual(recheck);
      expect(
        (await alerts({ period: "30", page: 1, view: "counts" })).billing,
      ).toEqual([]);
      await tx.$executeRaw`UPDATE task SET visibility='PRIVATE' WHERE id='metered31'`;
      expect(await readRecheck()).toBeUndefined();
      await tx.$executeRaw`UPDATE task SET visibility='PUBLIC' WHERE id='metered31'`;
      await tx.$executeRaw`UPDATE project_seo_observation SET "checkSummary"='{"recheck":{"actions":-1}}' WHERE id=${id(315)}::uuid`;
      expect(await readRecheck()).toBeUndefined();
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT recheck`;
      await tx.$executeRaw`RELEASE SAVEPOINT recheck`;
      await tx.$executeRaw`UPDATE task SET "archivedAt"=now() WHERE id='metered31'`;
      expect((await readSeoRun(saved.id, tx))?.artifactAccess).toBe(true);
      expect(
        (await billing()).billing.find((row) => row.taskId === "metered31")
          ?.reportFormats,
      ).toEqual(["json"]);
      await tx.$executeRaw`UPDATE task SET visibility='PRIVATE' WHERE id='metered31'`;
      expect((await readSeoRun(saved.id, tx))?.artifactAccess).toBe(false);
      await tx.$executeRaw`UPDATE seo_audit SET "archivedAt"=now() WHERE id=${id(31)}::uuid`;
      expect(await readAdminSeoTimeline(saved.id, tx)).toBeUndefined();
      await tx.$executeRaw`UPDATE seo_audit SET "archivedAt"=NULL WHERE id=${id(31)}::uuid`;
      expect(done.pricingAttention).toBe(1);
      expect(await incident("metered32")).toMatchObject({
        severity: "critical",
        reasons: ["priceUnverified"],
      });
      expect(
        done.billing.find((row) => row.taskId === "metered31"),
      ).toMatchObject({
        status: "settled",
        chargedCredits: 900,
        cost,
        recovery,
      });
      await tx.$executeRaw`UPDATE project_seo_analysis SET request=request || jsonb_build_object('fullAuditRecovery',${JSON.stringify({ ...recovery, failures: [{ url: "https://shop.test/blocked?token=secret", reason: "unresolved" }] })}::jsonb) WHERE "taskId"='metered31'`;
      expect(
        (await billing()).billing.find((row) => row.taskId === "metered31")
          ?.recovery,
      ).toBeNull();
      expect(
        done.billing.find((row) => row.taskId === "metered32"),
      ).toMatchObject({
        status: "unverified",
        chargedCredits: null,
        cost: null,
      });
      // Charged sorts by what the table shows: an attempted charge with nothing charged reads 0.
      await tx.$executeRaw`INSERT INTO "taskEvent" ("taskId",status,"coworkerId",cents,"createdAt",id) VALUES ('metered33','OUT_OF_CREDITS','worker',9000000000000,timezone('UTC',now()),'sort-attempt')`;
      const shown = (row: {
        chargedCredits: number | null;
        attemptedCredits: number | null;
      }) => row.chargedCredits ?? (row.attemptedCredits != null ? 0 : null);
      const byCharged = (
        await alerts({
          period: "all",
          page: 1,
          view: "billing",
          sort: "charged",
          order: "asc",
        })
      ).billing.map(shown);
      expect(byCharged.slice(0, 2)).toEqual([0, 900]);
      expect(byCharged.slice(2).every((value) => value === null)).toBe(true);
      await tx.$executeRaw`DELETE FROM "taskEvent" WHERE id='sort-attempt'`;
      await tx.$executeRaw`UPDATE task SET status='READY', "assigneeId"='replacement' WHERE id='metered31'`;
      expect(
        (await billing()).billing.find((row) => row.taskId === "metered31"),
      ).toMatchObject({ status: "settled", chargedCredits: 900, cost });
      // A valid-looking breakdown still has to explain the recorded debit under the approved terms.
      await tx.$executeRaw`UPDATE project_seo_analysis SET request=jsonb_set(request,'{fullAuditCost,gatewayMicroUsd}','1') WHERE "taskId"='metered31'`;
      expect(
        (await billing()).billing.find((row) => row.taskId === "metered31"),
      ).toMatchObject({
        status: "unverified",
        chargedCredits: 900,
        cost: null,
      });
      expect(JSON.stringify(done)).not.toMatch(
        /real-debit|injected|private-property|example\.test/,
      );
      expect(await incident("metered31")).toMatchObject({
        severity: "critical",
        reasons: ["priceUnverified"],
      });
      await tx.$executeRaw`UPDATE project_seo_analysis SET request=jsonb_set(request,'{fullAuditCost}',${JSON.stringify(cost)}::jsonb) WHERE "taskId"='metered31'`;
      await tx.$executeRaw`INSERT INTO ${netTable("mainnet", "Transaction")} VALUES ('duplicate-debit',-9000000000000)`;
      await tx.$executeRaw`INSERT INTO "taskEvent" ("taskId",status,"coworkerId",network,cents,"createdAt",id) VALUES ('metered31','COMPLETED','worker','mainnet',9000000000000,timezone('UTC',now()),'duplicate')`;
      await linkFixtureEvents(tx, [["duplicate", "duplicate-debit"]]);
      expect(
        (await billing()).billing.find((row) => row.taskId === "metered31"),
      ).toMatchObject({
        status: "unverified",
        attemptedCredits: 900,
        chargedCredits: 1800,
        cost: null,
      });
      expect(await incident("metered31")).toMatchObject({
        severity: "critical",
        reasons: ["priceUnverified"],
      });
      // Billing anomalies stay attached to the original run when the next scheduled audit fails.
      await tx.$executeRaw`INSERT INTO project_seo_analysis VALUES (${id(931)}::uuid,${id(31)}::uuid,NULL,'owner','{}','failed','next31','audit_full',timezone('UTC',now())+interval '1 minute',timezone('UTC',now()),NULL)`;
      await tx.$executeRaw`INSERT INTO task VALUES ('next31','worker','FAILED',timezone('UTC',now()))`;
      await tx.$executeRaw`INSERT INTO "taskEvent" ("taskId",status,"coworkerId","createdAt",id) VALUES ('next31','FAILED','worker',timezone('UTC',now()),'failure')`;
      // One alert per audit: the newest run fills the row, every alerting run stays listed with its own reasons.
      const audit31 = await incident("next31");
      expect(audit31).toMatchObject({
        id: id(31),
        runId: id(931),
        severity: "critical",
        reasons: ["priceUnverified", "workerFailed"],
        handled: null,
      });
      expect(
        audit31?.runs.map(({ taskId, reasons, severity }) => ({
          taskId,
          reasons,
          severity,
        })),
      ).toEqual([
        { taskId: "next31", reasons: ["workerFailed"], severity: "critical" },
        {
          taskId: "metered31",
          reasons: ["priceUnverified"],
          severity: "critical",
        },
      ]);
      expect(audit31?.runs.map((r) => r.id)).toEqual([id(931), id(331)]);
      expect(await incident("metered31")).toBeUndefined();
      // Page counts explain the run with the page problem, not the newest run without one.
      await tx.$executeRaw`INSERT INTO project_seo_observation VALUES(${id(9311)}::uuid,${id(31)}::uuid,NULL,'metered31','seo_coworker','audit_full',NULL,'{"pageRunFailures":2}',ARRAY[${id(9312)}::uuid],timezone('UTC',now()))`;
      const pages = await incident("next31");
      expect(pages?.reasons).toContain("pageException");
      expect(pages).toMatchObject({ failedPages: 2, attemptedPages: 3 });
      // A newer run below the failure rate does not lend its counts to the older run's rate problem.
      await tx.$executeRaw`INSERT INTO project_seo_observation VALUES(${id(9313)}::uuid,${id(31)}::uuid,NULL,'next31','seo_coworker','audit_full',NULL,'{"pageRunFailures":1}',ARRAY[${id(9314)}::uuid,${id(9315)}::uuid,${id(9316)}::uuid,${id(9317)}::uuid],timezone('UTC',now()))`;
      const mixed = await incident("next31");
      expect(mixed?.runs[0]?.reasons).toContain("pageException");
      expect(mixed?.runs[0]?.reasons).not.toContain("pageFailureRate");
      expect(mixed?.reasons).toContain("pageFailureRate");
      expect(mixed).toMatchObject({ failedPages: 2, attemptedPages: 3 });
      await tx.$executeRaw`DELETE FROM project_seo_observation WHERE id IN (${id(9311)}::uuid, ${id(9313)}::uuid)`;

      // Handled covers the newest run and the reasons staff saw. A stale run or a reason staff did not see keeps it open.
      const states = async () => {
        const open = await alerts({ period: "30", page: 1, state: "open" });
        const handled = await alerts({
          period: "30",
          page: 1,
          state: "handled",
        });
        return { open, handled };
      };
      const before = await states();
      const mark = (runId: string, reasons: string[]) =>
        tx.$executeRaw`INSERT INTO seo_alert_handled ("alertId","runId",reasons,note,"handledBy") VALUES (${id(31)}::uuid,${runId}::uuid,${reasons}::text[],'refunded','owner1')
          ON CONFLICT ("alertId") DO UPDATE SET "runId"=EXCLUDED."runId", reasons=EXCLUDED.reasons`;
      for (const [runId, reasons, cause] of [
        [id(931), ["workerFailed"], "newReason"],
        [id(331), ["priceUnverified", "workerFailed"], "newRun"],
      ] as const) {
        await mark(runId, [...reasons]);
        const stillOpen = await states();
        expect(
          stillOpen.open.items.find((row) => row.id === id(31))?.reopened
            ?.cause,
        ).toBe(cause);
        expect(stillOpen.handled.handled).toBe(before.open.handled);
      }
      await mark(id(931), ["workerFailed", "priceUnverified", "auditFailed"]);
      const after = await states();
      expect(after.open.items.some((row) => row.id === id(31))).toBe(false);
      expect(after.open.total).toBe(before.open.total - 1);
      expect(after.open.critical).toBe(before.open.critical - 1);
      expect(after.handled.handled).toBe(before.open.handled + 1);
      expect(after.handled.items.map((row) => row.id)).toEqual([id(31)]);
      expect(after.handled.items[0]?.handled).toMatchObject({
        byName: "Ada",
        note: "refunded",
      });
      // A new event on an alerting run after the handling opens the alert again; the old handling shows as reopened.
      await tx.$executeRaw`UPDATE seo_alert_handled SET "handledAt"=timezone('UTC',now())-interval '1 hour'`;
      const reopened = await alerts({
        period: "30",
        page: 1,
        state: "reopened",
      });
      expect(reopened.items.map((row) => row.id)).toEqual([id(31)]);
      expect(reopened.items[0]).toMatchObject({
        handled: null,
        reopened: { byName: "Ada", note: "refunded", cause: "newEvent" },
      });
      expect(reopened.reopened).toBe(1);
      expect((await states()).open.items.some((row) => row.id === id(31))).toBe(
        true,
      );
      await tx.$executeRaw`UPDATE seo_alert_handled SET "handledAt"=timezone('UTC',now())`;
      // Row writes are not events: a rename, a recovery note or a repeated rejection keeps the alert handled.
      await tx.$executeRaw`UPDATE task SET "updatedAt"=timezone('UTC',now())+interval '5 minutes' WHERE id IN ('next31','metered31')`;
      await tx.$executeRaw`UPDATE project_seo_analysis SET "updatedAt"=timezone('UTC',now())+interval '5 minutes' WHERE "auditId"=${id(31)}::uuid`;
      expect((await states()).handled.items.map((row) => row.id)).toEqual([
        id(31),
      ]);
      // The PUT write: a page that did not see the stored handling cannot replace it, a run of another audit is refused.
      const markRun = (
        runId: string,
        note: string,
        seenAt: string | null,
        alertId = id(31),
      ) =>
        markAdminSeoAlertHandled(
          {
            alertId,
            runId,
            reasons: ["workerFailed", "priceUnverified", "auditFailed"],
            note,
            handledBy: "owner1",
            seenAt,
          },
          tx,
        );
      const shownAt = async () => {
        const row = (await states()).handled.items.find(
          (item) => item.id === id(31),
        );
        return row?.handled?.at ?? null;
      };
      expect(await markRun(id(931), "stale", null)).toBe("changed");
      expect(await markRun(id(931), "stale", "2020-01-01T00:00:00.000Z")).toBe(
        "changed",
      );
      expect(await markRun(id(931), "refunded", await shownAt(), id(32))).toBe(
        "notFound",
      );
      const firstAt = await shownAt();
      expect(await markRun(id(931), "refunded", firstAt)).toBe("handled");
      // Every write moves the version on, also within one millisecond: the first page's seenAt is now stale.
      const secondAt = await shownAt();
      expect(secondAt).toEqual(expect.any(String));
      expect(secondAt).not.toBe(firstAt);
      expect(await markRun(id(931), "stale", firstAt)).toBe("changed");
      // The version now runs ahead of the clock; an event after the save still opens the alert again.
      await tx.$executeRaw`SAVEPOINT late_event`;
      await tx.$executeRaw`UPDATE "taskEvent" SET "createdAt"=timezone('UTC',now())+interval '500 microseconds' WHERE "taskId"='next31'`;
      const lateEvent = await alerts({
        period: "30",
        page: 1,
        state: "reopened",
      });
      expect(
        lateEvent.items.find((row) => row.id === id(31))?.reopened?.cause,
      ).toBe("newEvent");
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT late_event`;
      await tx.$executeRaw`RELEASE SAVEPOINT late_event`;
      // Reopen deletes only the handling staff saw.
      const reopen = (seenAt: string | null) =>
        reopenAdminSeoAlert({ alertId: id(31), seenAt: seenAt as string }, tx);
      const current = await shownAt();
      expect(await reopen(firstAt)).toBe("changed");
      expect(await shownAt()).toBe(current);
      // The same instant without milliseconds matches; a handling deleted after the page loaded is not brought back.
      const [{ secondsAt }] = await tx.$queryRaw<{ secondsAt: string }[]>`
        UPDATE seo_alert_handled SET "updatedAt"=date_trunc('second', "updatedAt") WHERE "alertId"=${id(31)}::uuid
        RETURNING to_char("updatedAt",'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "secondsAt"`;
      expect(await markRun(id(931), "refunded", secondsAt)).toBe("handled");
      const beforeDelete = await shownAt();
      // With the seen handling deleted the alert is open; with nothing stored it already is.
      expect(await reopen(beforeDelete)).toBe("reopened");
      expect(await shownAt()).toBeNull();
      expect(await reopen(beforeDelete)).toBe("reopened");
      expect(await markRun(id(931), "stale", beforeDelete)).toBe("changed");
      expect(await markRun(id(931), "refunded", null)).toBe("handled");
      expect(
        (await states()).handled.items.find((row) => row.id === id(31))?.handled
          ?.note,
      ).toBe("refunded");
      // Without a state the notify job still reads the handled alert.
      expect(await incident("next31")).toBeDefined();
      // The period picks which alerts list, never which run is newest: an old newest run keeps the alert handled.
      await tx.$executeRaw`UPDATE project_seo_analysis SET "updatedAt"=timezone('UTC',now())-interval '40 days' WHERE "taskId"='next31'`;
      await tx.$executeRaw`UPDATE task SET "updatedAt"=timezone('UTC',now())-interval '40 days' WHERE id='next31'`;
      await tx.$executeRaw`UPDATE "taskEvent" SET "createdAt"=timezone('UTC',now())-interval '40 days' WHERE "taskId"='next31'`;
      const oldHead = await states();
      expect(oldHead.open.items.some((row) => row.id === id(31))).toBe(false);
      expect(oldHead.handled.items.map((row) => row.runId)).toEqual([id(931)]);
      // A newest run that stops alerting does not open what staff already handled.
      await tx.$executeRaw`DELETE FROM "taskEvent" WHERE "taskId"='next31'`;
      await tx.$executeRaw`UPDATE task SET status='RUNNING', "updatedAt"=timezone('UTC',now()) WHERE id='next31'`;
      await tx.$executeRaw`UPDATE project_seo_analysis SET status='running', "updatedAt"=timezone('UTC',now()) WHERE "taskId"='next31'`;
      const recovered = await states();
      expect(recovered.open.items.some((row) => row.id === id(31))).toBe(false);
      expect(recovered.handled.items.map((row) => row.runId)).toEqual([
        id(331),
      ]);
      // The head went back to an older run: staff who saw the stored handling can save on it.
      expect(await markRun(id(331), "again", await shownAt())).toBe("handled");
      await tx.$executeRaw`DELETE FROM seo_alert_handled`;
      // With nothing stored, any run of the audit is written.
      expect(await markRun(id(331), "first", null)).toBe("handled");
      await tx.$executeRaw`DELETE FROM seo_alert_handled`;
      await tx.$executeRaw`DELETE FROM project_seo_analysis WHERE "taskId"='next31'`;

      // An explicitly approved paid Light audit bills on its stored terms (150 minimum, no cap) like a full
      // audit. It has no Search Console step and imports an audit_lite report, so neither is a fault.
      // A custom audit_lite check without that approval stays out of billing and alerts.
      const lightCost = {
        version: 1,
        gatewayMicroUsd: 0,
        directModelMicroUsd: 0,
        dataForSeoMicroUsd: 1_000_000,
        otherApiMicroUsd: 0,
      };
      const lightRequest = {
        kind: "audit_lite",
        lightAudit: true,
        price: SEO_LIGHT_AUDIT_PRICE,
        pageUrls: ["https://example.test/light"],
        fullAuditBillingContext: {
          ...fullAuditBillingContext,
          ownerId: "lightowner",
        },
      };
      for (const n of [41, 42, 43, 44])
        await tx.$executeRaw`INSERT INTO seo_audit VALUES (${id(n)}::uuid,${workspace}::uuid,NULL)`;
      for (const [n, request, analysisStatus, taskStatus] of [
        [
          41,
          { ...lightRequest, fullAuditCost: lightCost },
          "completed",
          "COMPLETED",
        ],
        [
          42,
          { ...lightRequest, pendingFullAuditCost: lightCost },
          "requested",
          "OUT_OF_CREDITS",
        ],
        [
          43,
          { ...lightRequest, fullAuditCost: lightCost },
          "completed",
          "COMPLETED",
        ],
        [
          44,
          {
            kind: "audit_lite",
            pageUrls: ["https://example.test/light"],
            budget: { maxProviderCalls: 5 },
          },
          "completed",
          "COMPLETED",
        ],
      ] as const) {
        await tx.$executeRaw`INSERT INTO project_seo_analysis VALUES (${id(360 + n)}::uuid,${id(n)}::uuid,NULL,'lightowner',${JSON.stringify(request)}::jsonb,${analysisStatus},${"light" + n},'audit_lite',timezone('UTC',now()),timezone('UTC',now()),NULL)`;
        await tx.$executeRaw`INSERT INTO task VALUES (${"light" + n},'worker',${taskStatus},timezone('UTC',now())-interval '20 minutes')`;
      }
      await tx.$executeRaw`INSERT INTO ${netTable("mainnet", "Transaction")} VALUES ('light-debit',-1500000000000),('light-wrong-debit',-1200000000000)`;
      await tx.$executeRaw`INSERT INTO "taskEvent" ("taskId",status,"coworkerId",network,cents,"createdAt",id) VALUES
        ('light41','COMPLETED','worker','mainnet',1500000000000,timezone('UTC',now())-interval '20 minutes','light-settled'),
        ('light42','OUT_OF_CREDITS','worker',NULL,1500000000000,timezone('UTC',now()),'light-paused'),
        ('light43','COMPLETED','different','mainnet',1200000000000,timezone('UTC',now()),'light-untrusted'),
        ('light44','COMPLETED','different','mainnet',1200000000000,timezone('UTC',now()),'custom-paid')`;
      await tx.$executeRaw`INSERT INTO project_seo_observation VALUES(${id(90)}::uuid,${id(41)}::uuid,NULL,'light41','seo_coworker','audit_lite',NULL,'{}',ARRAY[${id(91)}::uuid],timezone('UTC',now()))`;
      await tx.$executeRaw`INSERT INTO seo_connection ("workspaceId","userId",provider,status) VALUES (${workspace}::uuid,'lightowner','search_console','NEEDS_RECONNECT')`;
      await linkFixtureEvents(tx, [
        ["light-settled", "light-debit"],
        ["light-untrusted", "light-wrong-debit"],
        ["custom-paid", "light-wrong-debit"],
      ]);
      const lightBilling = await alerts({
        period: "all",
        page: 1,
        view: "billing",
      });
      expect(
        lightBilling.billing.find((row) => row.taskId === "light41"),
      ).toMatchObject({
        status: "settled",
        approvedMaxCredits: null,
        chargedCredits: 150,
        attemptedCredits: 150,
        cost: lightCost,
      });
      expect(
        lightBilling.billing.find((row) => row.taskId === "light42"),
      ).toMatchObject({
        status: "needsCredits",
        chargedCredits: null,
        attemptedCredits: 150,
        cost: lightCost,
      });
      expect(
        lightBilling.billing.find((row) => row.taskId === "light43"),
      ).toMatchObject({
        status: "unverified",
        chargedCredits: 120,
        cost: null,
      });
      expect(lightBilling.billing.some((row) => row.taskId === "light44")).toBe(
        false,
      );
      expect(
        (await alerts({ period: "all", page: 1 })).items
          .filter((row) => row.taskId?.startsWith("light"))
          .map((row) => [row.taskId, row.severity, row.reasons]),
      ).toEqual([
        ["light43", "critical", ["priceUnverified"]],
        ["light42", "warning", ["priceNeedsCredits"]],
      ]);
      expect(
        (
          await alerts({ period: "all", page: 1, view: "connections" })
        ).connections.some((row) => row.userId === "lightowner"),
      ).toBe(false);
      expect(
        (await alerts({ period: "all", page: 1 })).items.find(
          (row) => row.taskId === "light41",
        ),
      ).toBeUndefined();
      await tx.$executeRaw`DELETE FROM project_seo_observation WHERE "sourceTaskId"='light41'`;
      expect(
        (await alerts({ period: "all", page: 1 })).items.find(
          (row) => row.taskId === "light41",
        ),
      ).toMatchObject({ severity: "critical", reasons: ["reportMissing"] });

      // Close these temporary runs so the existing all-period historic assertions stay independent.
      await tx.$executeRaw`UPDATE seo_audit SET "archivedAt"=timezone('UTC',now()) WHERE id IN (${id(31)}::uuid,${id(32)}::uuid,${id(33)}::uuid,${id(34)}::uuid,${id(35)}::uuid,${id(41)}::uuid,${id(42)}::uuid,${id(43)}::uuid,${id(44)}::uuid)`;

      // A later edit to a completed Task does not reset the grace period. A late import clears the incident.
      for (const [n, minutes] of [
        [11, 16],
        [12, 2],
      ]) {
        await tx.$executeRaw`INSERT INTO seo_audit VALUES (${id(n)}::uuid,${workspace}::uuid,NULL)`;
        await tx.$executeRaw`INSERT INTO project_seo_analysis VALUES (${id(100 + n)}::uuid,${id(n)}::uuid,NULL,'late-owner','{}','requested',${"late" + n},'audit_full',timezone('UTC',now()),timezone('UTC',now()),NULL)`;
        await tx.$executeRaw`INSERT INTO task VALUES (${"late" + n},'worker','COMPLETED',timezone('UTC',now()))`;
        await tx.$executeRaw`INSERT INTO "taskEvent" VALUES (${"late" + n},'COMPLETED','worker',timezone('UTC',now())-make_interval(mins=>${minutes}::int),'complete')`;
      }
      const late = await alerts({ period: "all", page: 1 });
      expect(late.items.find((row) => row.id === id(11))?.reasons).toEqual([
        "reportMissing",
      ]);
      expect(late.items.some((row) => row.id === id(12))).toBe(false);
      await tx.$executeRaw`UPDATE seo_audit SET "archivedAt"=timezone('UTC',now()) WHERE id=${id(11)}::uuid`;
      expect(
        (await alerts({ period: "all", page: 1 })).items.some(
          (row) => row.id === id(11),
        ),
      ).toBe(false);
      await tx.$executeRaw`UPDATE seo_audit SET "archivedAt"=NULL WHERE id=${id(11)}::uuid`;
      await tx.$executeRaw`INSERT INTO project_seo_observation VALUES(${id(80)}::uuid,${id(11)}::uuid,NULL,'late11','seo_coworker','audit_full',NULL,'{}',ARRAY[${id(81)}::uuid],timezone('UTC',now()))`;
      await tx.$executeRaw`UPDATE project_seo_analysis SET status='completed' WHERE "taskId"='late11'`;
      expect(
        (await alerts({ period: "all", page: 1 })).items.some(
          (row) => row.id === id(11),
        ),
      ).toBe(false);
      expect((await alerts({ period: "all", page: 2 })).items).toEqual([]);
      expect(
        await alerts({ period: "all", page: 1, view: "counts" }),
      ).toMatchObject({ total: 8, critical: 2, warning: 5, items: [] });

      // The read keeps only part of each stored document. Missing, empty and wrongly typed parts must read as before.
      const page = (name: string) => `https://json.test/${name}`;
      const failedNote = `Page not audited: ${page("a")} (the page Run failed: timeout)`;
      const approved = { pageUrls: [page("a"), page("b")] };
      const oneOfTwo = ["pageException", "pageFailureRate"];
      for (const [index, [request, reports, expected]] of (
        [
          [approved, [], undefined],
          [null, [{}], undefined],
          [[], [{ notes: [failedNote] }], undefined],
          [approved, [{}], undefined],
          [approved, [null], undefined],
          [approved, [[]], undefined],
          [approved, [["notes", "pageRunFailures"]], undefined],
          [approved, ["notes"], undefined],
          [approved, [{ notes: failedNote }], undefined],
          [approved, [{ notes: [failedNote] }], oneOfTwo],
          [approved, [{ notes: [failedNote], pageUrls: null }], oneOfTwo],
          [
            approved,
            [{ notes: [failedNote], pageUrls: [page("a")] }],
            undefined,
          ],
          [
            approved,
            [{ notes: [failedNote], pageRunFailures: null }],
            undefined,
          ],
          [approved, [{ pageRunFailures: "1" }], undefined],
          [
            approved,
            [
              { specialistFailures: ["seasonal"], notes: [failedNote] },
              { sourceFailures: ["lighthouseFailed"], findings: ["unused"] },
            ],
            ["lighthouseFailed"],
          ],
        ] satisfies [unknown, unknown[], string[] | undefined][]
      ).entries()) {
        const n = 600 + index;
        const label = JSON.stringify([request, reports]);
        await tx.$executeRaw`INSERT INTO seo_audit VALUES (${id(n)}::uuid,${workspace}::uuid,NULL)`;
        await tx.$executeRaw`INSERT INTO project_seo_analysis VALUES (${id(n + 100)}::uuid,${id(n)}::uuid,NULL,'json-owner',${JSON.stringify(request)}::jsonb,'completed',${"json" + n},'audit_full',timezone('UTC',now()),timezone('UTC',now()),NULL)`;
        for (const [age, report] of reports.toReversed().entries())
          await tx.$executeRaw`INSERT INTO project_seo_observation VALUES(${id(n * 10 + age)}::uuid,${id(n)}::uuid,NULL,${"json" + n},'seo_coworker','audit_full',NULL,${JSON.stringify(report)}::jsonb,ARRAY[${id(n)}::uuid],timezone('UTC',now())-make_interval(hours=>${age}::int))`;
        const alert = (await alerts({ period: "all", page: 1 })).items.find(
          (row) => row.id === id(n),
        );
        expect(alert?.reasons, label).toEqual(expected);
        if (expected === oneOfTwo)
          expect(alert, label).toMatchObject({
            failedPages: 1,
            attemptedPages: 2,
            failedPageUrls: [page("a")],
          });
      }
      // Several analyses of one audit: each run keeps the reasons of its own newest report.
      await tx.$executeRaw`INSERT INTO project_seo_analysis VALUES (${id(790)}::uuid,${id(614)}::uuid,NULL,'json-owner','{}','failed','json790','audit_full',timezone('UTC',now())+interval '1 minute',timezone('UTC',now()),NULL)`;
      await tx.$executeRaw`INSERT INTO project_seo_observation VALUES(${id(7900)}::uuid,${id(614)}::uuid,NULL,'json790','seo_coworker','audit_full',NULL,'{"specialistFailures":["exploration"]}',ARRAY[${id(614)}::uuid],timezone('UTC',now()))`;
      expect(
        (await alerts({ period: "all", page: 1 })).items
          .find((row) => row.id === id(614))
          ?.runs.map((row) => row.reasons),
      ).toEqual([["auditFailed", "explorationFailed"], ["lighthouseFailed"]]);

      const spans = (step: string) => [{ step, startMs: 1, endMs: 2 }];
      for (const [index, [costDetail, hasTimeline, shown]] of (
        [
          [undefined, false, null],
          [null, false, null],
          [[], false, null],
          [{}, false, null],
          [detail, false, detail],
          [{ ...detail, timeline: null }, false, detail],
          [{ ...detail, timeline: [] }, false, detail],
          [{ ...detail, timeline: "text" }, false, detail],
          [{ ...detail, timeline: {} }, true, detail],
          [
            { ...detail, timeline: { omitted: 0, spans: spans("crawl") } },
            true,
            detail,
          ],
        ] satisfies [unknown, boolean, unknown][]
      ).entries()) {
        const n = 800 + index;
        const request = {
          ...lightRequest,
          pendingFullAuditCost: lightCost,
          fullAuditCostDetail: costDetail,
        };
        await tx.$executeRaw`INSERT INTO seo_audit VALUES (${id(n)}::uuid,${workspace}::uuid,NULL)`;
        await tx.$executeRaw`INSERT INTO project_seo_analysis VALUES (${id(n + 100)}::uuid,${id(n)}::uuid,NULL,'lightowner',${JSON.stringify(request)}::jsonb,'requested',${"json" + n},'audit_lite',timezone('UTC',now()),timezone('UTC',now()),NULL)`;
        await tx.$executeRaw`INSERT INTO task VALUES (${"json" + n},'worker','OUT_OF_CREDITS',timezone('UTC',now()))`;
        await tx.$executeRaw`INSERT INTO "taskEvent" ("taskId",status,"coworkerId",cents,"createdAt",id) VALUES (${"json" + n},'OUT_OF_CREDITS','worker',1500000000000,timezone('UTC',now()),${"json" + n})`;
        const row = (
          await alerts({ period: "all", page: 1, view: "billing" })
        ).billing.find((item) => item.taskId === "json" + n);
        expect(row, JSON.stringify(costDetail)).toMatchObject({
          status: "needsCredits",
          cost: lightCost,
          hasTimeline,
          costDetail: shown,
        });
      }

      // The experiment comparison confirms a release from the recorded timeline of that same run.
      for (const [index, [arm, timeline]] of (
        [
          ["A", { omitted: 0, spans: spans("plan.release.baseline") }],
          ["A", { omitted: 0, spans: spans("plan.release.candidate") }],
          ["A", { omitted: 0, spans: spans("plan.release.baseline")[0] }],
          ["A", undefined],
          [
            "B",
            {
              omitted: 0,
              spans: [...spans("crawl"), ...spans("plan.release.candidate")],
            },
          ],
        ] as const
      ).entries()) {
        const run = id(960 + index);
        const release = arm === "A" ? "baseline" : "candidate";
        const experiment = { test: "json", epoch: 1, arm, release };
        const request = {
          price: seoFullAuditPrice(),
          fullAuditBillingContext,
          fullAuditCostDetail: { ...detail, timeline },
          seoExperiment: experiment,
          experimentAssignment: {
            ...experiment,
            enrollmentBps: 10_000,
            candidateBps: 5_000,
            candidate: "candidate",
            surface: seoPlanExperiment.surface,
            environment: "test",
            indexId: run,
          },
        };
        await tx.$executeRaw`INSERT INTO seo_audit VALUES (${id(950 + index)}::uuid,${workspace}::uuid,NULL)`;
        await tx.$executeRaw`INSERT INTO project_seo_analysis VALUES (${run}::uuid,${id(950 + index)}::uuid,NULL,'owner',${JSON.stringify(request)}::jsonb,'requested',NULL,'audit_full',timezone('UTC',now()),timezone('UTC',now()),NULL)`;
      }
      expect(
        (await alerts({ period: "all", page: 1, view: "billing" })).experiments,
      ).toMatchObject([
        {
          test: "json",
          arms: [
            { arm: "A", assigned: 4, exposureConfirmed: 1 },
            { arm: "B", assigned: 1, exposureConfirmed: 1 },
          ],
        },
      ]);
      await tx.$executeRawUnsafe(
        `DROP SCHEMA "${sharedSchema}", "${mainnetSchema}" CASCADE`,
      );
    });
  },
);
