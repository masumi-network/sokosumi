import type { PrismaRaw } from "@sokosumi/database/client";
import { v7 as uuidv7 } from "uuid";

import type { MainnetScope, SharedDb } from "@/lib/db/network-scope";
import type { StoredTaskX402Payment } from "./task-x402-payment.replay";

/** Read a payment on the shared transaction's connection after the schema split. */
export async function readStoredPayment(
  scope: MainnetScope,
  tx: SharedDb,
  where: PrismaRaw.Sql,
) {
  const [payment] = await tx.$queryRaw<StoredTaskX402Payment[]>`
    SELECT id, status::text, "agentId", "caip2Network", asset, amount, "payTo",
           "demandFingerprint", "attemptId", "xPaymentHeader", "validBefore",
           "failureReason", "signAttemptCount", "processingAt"
    FROM ${scope.networkTable("task_x402_payment")} WHERE ${where}`;
  return payment ?? null;
}

export async function insertPendingPayment(
  scope: MainnetScope,
  tx: SharedDb,
  data: {
    idempotencyKey: string;
    taskId: string;
    agentId: string;
    caip2Network: string;
    asset: string;
    amount: string;
    payTo: string;
    demandFingerprint: string;
    taskEventId: string;
    transactionId: string;
    signAttemptCount: number;
    processingAt: Date;
    signRiskExpiresAt: Date;
  },
) {
  const [record] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO ${scope.networkTable("task_x402_payment")}
      (id, "createdAt", "updatedAt", "idempotencyKey", "taskId", "agentId",
       "caip2Network", asset, amount, "payTo", "demandFingerprint", "taskEventId",
       "transactionId", "signAttemptCount", "processingAt", "signRiskExpiresAt")
    VALUES (${uuidv7()}, statement_timestamp(), statement_timestamp(),
      ${data.idempotencyKey}, ${data.taskId}, ${data.agentId}, ${data.caip2Network},
      ${data.asset}, ${data.amount}, ${data.payTo}, ${data.demandFingerprint},
      ${data.taskEventId}, ${data.transactionId}, ${data.signAttemptCount},
      ${data.processingAt}, ${data.signRiskExpiresAt})
    RETURNING id`;
  if (!record) throw new Error("The Task payment insert returned no id");
  return record;
}
