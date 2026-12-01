import { appendFileSync } from "node:fs";
import type { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import { expect } from "vitest";

import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

const names = testSchemaNames();
export const shared = (name: string) =>
  `"${names.DATABASE_SCHEMA_SHARED}"."${name}"`;
export type Network = "mainnet" | "preprod";
export const networks: readonly Network[] = onSplitLayout
  ? ["mainnet", "preprod"]
  : ["mainnet"];
export const net = (on: Network, name: string) =>
  `"${on === "mainnet" ? names.DATABASE_SCHEMA_MAINNET : names.DATABASE_SCHEMA_PREPROD}"."${name}"`;
export const link = (on: Network) => net(on, "soko_bot_delegation_job");
export const delegation = shared("soko_bot_delegation");

// Include a legacy untagged hire, a Preprod tag even on today's layout and
// the same Job id on both Networks. Each race gets its own committed family.
export async function seed(db: Client) {
  const ids = {
    user: uuidv7(),
    workspace: uuidv7(),
    bot: uuidv7(),
    turn: uuidv7(),
    agent: uuidv7(),
    job: uuidv7(),
    mainnet: uuidv7(),
    preprod: uuidv7(),
    untagged: uuidv7(),
  };
  await db.query(
    `INSERT INTO ${shared("user")} (id, name, email, "emailVerified", "createdAt", "updatedAt")
    VALUES ($1, 'Delegation', $1 || '@example.invalid', false, now(), now())`,
    [ids.user],
  );
  await db.query(
    `INSERT INTO ${shared("workspace")} (id, "updatedAt", "userId") VALUES ($1, now(), $2)`,
    [ids.workspace, ids.user],
  );
  await db.query(
    `INSERT INTO ${shared("soko_bot")} (id, "updatedAt", "workspaceId") VALUES ($1, now(), $2)`,
    [ids.bot, ids.workspace],
  );
  await db.query(
    `INSERT INTO ${shared("soko_bot_turn")} (id,"updatedAt","sokoBotId","workspaceId",source,"clientTurnId","userMessage","capabilityNames","deadlineAt")
    VALUES ($1,now(),$2,$3,'CHAT','turn','hire','{}',now())`,
    [ids.turn, ids.bot, ids.workspace],
  );
  for (const on of networks) {
    await db.query(
      `INSERT INTO ${net(on, "AgentPricing")}(id,"updatedAt","pricingType") VALUES ($1,now(),'FREE')`,
      [ids.agent],
    );
    await db.query(
      `INSERT INTO ${net(on, "Agent")}(id,"updatedAt","blockchainIdentifier",name,"lastUptimeCheck","uptimeCount","uptimeCheckCount","pricingId","isShown")
      VALUES ($1,now(),$1,'Agent',now(),1,1,$1,true)`,
      [ids.agent],
    );
    await db.query(
      `INSERT INTO ${net(on, "Job")}(id,"updatedAt","agentId","agentJobId","jobType","workspaceId")
      VALUES ($1,now(),$2,$1,'FREE',$3)`,
      [ids.job, ids.agent, ids.workspace],
    );
  }
  await db.query(
    `INSERT INTO ${delegation}(id,"updatedAt","turnId","toolCallId",kind,action,network,"jobId","lastSeenStatus")
    VALUES ($1,now(),$4,'main','JOB','hire','mainnet',NULL,'observed'),
           ($2,now(),$4,'pre','JOB','hire','preprod',NULL,NULL),
           ($3,now(),$4,'old','JOB','hire',NULL,$5,NULL)`,
    [ids.mainnet, ids.preprod, ids.untagged, ids.turn, ids.job],
  );
  return ids;
}

// These writers are checked against historical rows with an updatedAt before fixture promotion.
export async function markHistoricalDelegations(db: Client, turnId: string) {
  await db.query(
    `UPDATE ${delegation} SET "createdAt"=TIMESTAMP '2000-01-01', "updatedAt"=TIMESTAMP '2000-01-01' WHERE "turnId"=$1`,
    [turnId],
  );
}

export function delegationJobGateSql(
  network: Network,
  scope?: "turnId" | "id",
) {
  return `SELECT
    count(*) FILTER (WHERE j.id IS NOT NULL AND l."delegationId" IS NULL
      AND d."createdAt" >= $1::timestamp)::int AS job_without_link,
    count(*) FILTER (WHERE l."delegationId" IS NOT NULL
      AND d."jobId" IS DISTINCT FROM l."jobId")::int AS link_differs_from_column,
    count(*) FILTER (WHERE l."delegationId" IS NOT NULL
      AND d.network IS DISTINCT FROM l.network)::int AS link_differs_from_tag,
    count(*) FILTER (WHERE d."jobId" IS NOT NULL AND j.id IS NULL)::int AS column_names_missing_job
  FROM ${delegation} d
  LEFT JOIN ${net(network, "Job")} j ON j.id=d."jobId"
  LEFT JOIN ${link(network)} l ON l."delegationId"=d.id
  WHERE ${onSplitLayout ? `(COALESCE(d.network,'mainnet')='${network}' OR l."delegationId" IS NOT NULL)` : "true"}
  ${scope ? `AND d."${scope}"=$2::uuid` : ""}`;
}

export async function checkDelegationJobGate(
  db: Client,
  turnId: string,
  fixture: string,
) {
  for (const network of networks) {
    const {
      rows: [counts],
    } = await db.query(delegationJobGateSql(network, "turnId"), [
      "2001-01-01",
      turnId,
    ]);
    if (process.env.DECISION_GATE_OUT)
      appendFileSync(
        process.env.DECISION_GATE_OUT,
        JSON.stringify({ fixture, network, counts }) + "\n",
      );
    expect(counts).toEqual({
      job_without_link: 0,
      link_differs_from_column: 0,
      link_differs_from_tag: 0,
      column_names_missing_job: 0,
    });
  }
}
