import type { Client } from "pg";
import { v7 as uuidv7 } from "uuid";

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
