import assert from "node:assert/strict";
import { Client } from "pg";
import { admitDestination } from "../destination.js";
import { reportError } from "../runner.js";

try {
  const dst = admitDestination("deploy", "shared", process.env);
  const db = new Client(dst.pgConfig);
  try {
    await db.connect();
    const result = await db.query(
      "SELECT ssl, current_user AS owner, current_database() AS database FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()",
    );
    assert.equal(result.rows[0]?.ssl, true);
    assert.equal(result.rows[0]?.owner, dst.pgConfig.user);
    assert.equal(result.rows[0]?.database, dst.pgConfig.database);
    console.log("authenticated");
  } finally {
    await db.end();
  }
} catch (error) {
  process.exitCode = reportError(error);
}
