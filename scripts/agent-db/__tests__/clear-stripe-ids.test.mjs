import assert from "node:assert/strict";
import { describe, it } from "vitest";

import {
  CLEAR_STRIPE_IDS_SQL,
  clearPendingBranch,
  clearStripeIds,
  main,
} from "../clear-stripe-ids.mjs";

const HOST = "ep-copy-123.us-east-1.aws.neon.tech";
const URL_ = `postgresql://u:p@${HOST}/neondb`;
const BRANCH = {
  id: "br-copy",
  name: "preview/gh-1-pr-2",
  parent_id: "br-main",
  default: false,
  protected: false,
};
const PARENT = { id: "br-main", name: "main", default: true, protected: true };
const ENDPOINT = { branch_id: BRANCH.id, type: "read_write", host: HOST };
const ROWS = { rows: [{ users: 1, organizations: 2, subscriptions: 3 }] };

/** Neon answers by path; `overrides` replace an answer or throw. */
function fakeNeon({
  endpoints = [ENDPOINT],
  branch = BRANCH,
  parent = PARENT,
  fail,
} = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const { pathname, hostname } = new URL(String(url));
    calls.push({ hostname, pathname, method: init.method ?? "GET", init });
    if (fail?.(pathname)) throw new TypeError("fetch failed");
    const body = pathname.endsWith("/endpoints")
      ? { endpoints }
      : pathname === "/sql"
        ? ROWS
        : { branch: pathname.endsWith(`/${PARENT.id}`) ? parent : branch };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(body),
      json: async () => body,
    };
  };
  return { config: { apiKey: "k", projectId: "proj", fetchImpl }, calls };
}

const wrote = (calls) =>
  calls.some(({ pathname, method }) => pathname === "/sql" || method !== "GET");

describe("clearStripeIds", () => {
  it("asks Neon for the owner of the host, then clears over the direct URL", async () => {
    const { config, calls } = fakeNeon();
    const result = await clearStripeIds(config, URL_);
    assert.deepEqual(result, {
      branch: BRANCH,
      users: 1,
      organizations: 2,
      subscriptions: 3,
    });
    assert.deepEqual(
      calls.map(({ pathname }) => pathname),
      [
        "/api/v2/projects/proj/endpoints",
        "/api/v2/projects/proj/branches/br-copy",
        "/api/v2/projects/proj/branches/br-main",
        "/sql",
      ],
    );
    const sql = calls.at(-1);
    assert.equal(sql.hostname, HOST);
    assert.equal(sql.init.headers["Neon-Connection-String"], URL_);
    assert.equal(JSON.parse(sql.init.body).query, CLEAR_STRIPE_IDS_SQL);
  });

  it("accepts an agent branch", async () => {
    const { config } = fakeNeon({
      branch: { ...BRANCH, name: "cloud-agent-bc-1" },
    });
    assert.equal((await clearStripeIds(config, URL_)).users, 1);
  });

  for (const [refusal, setup, url, reason] of [
    [
      "a local Postgres URL",
      {},
      "postgresql://user:password@localhost:5432/sokosumi",
      /not the direct URL of a Neon branch/,
    ],
    [
      "a pooled URL",
      {},
      URL_.replace("ep-copy-123", "ep-copy-123-pooler"),
      /not the direct URL/,
    ],
    [
      "a host override in the URL",
      {},
      `${URL_}?host=ep-other.us-east-1.aws.neon.tech`,
      /not the direct URL/,
    ],
    ["Neon unreachable", { fail: () => true }, URL_, /fetch failed/],
    [
      "a host Neon does not list in the project",
      { endpoints: [{ ...ENDPOINT, host: "ep-other.neon.tech" }] },
      URL_,
      /no single endpoint/,
    ],
    [
      "a read-only endpoint",
      { endpoints: [{ ...ENDPOINT, type: "read_only" }] },
      URL_,
      /not a branch's read-write endpoint/,
    ],
    [
      "a branch lookup that returns another branch",
      { branch: { ...BRANCH, id: "br-other" } },
      URL_,
      /did not return the endpoint's branch/,
    ],
    [
      "the production branch",
      {
        branch: {
          ...BRANCH,
          name: "main",
          default: true,
          protected: true,
          parent_id: undefined,
        },
      },
      URL_,
      /"main" is not an agent or preview branch/,
    ],
    [
      "the daily review branch",
      { branch: { ...BRANCH, name: "review/daily" } },
      URL_,
      /"review\/daily" is not an agent or preview branch/,
    ],
    [
      "a default branch",
      { branch: { ...BRANCH, default: true } },
      URL_,
      /not known to be unprotected and not default/,
    ],
    [
      "a protected branch",
      { branch: { ...BRANCH, protected: true } },
      URL_,
      /not known to be unprotected and not default/,
    ],
    [
      "a branch whose protection Neon does not state",
      { branch: { ...BRANCH, protected: undefined } },
      URL_,
      /not known to be unprotected/,
    ],
    [
      "a branch whose parent is not the default branch",
      { parent: { ...PARENT, default: false } },
      URL_,
      /not a copy of the default branch/,
    ],
    [
      "a branch without a parent",
      { branch: { ...BRANCH, parent_id: undefined } },
      URL_,
      /has no parent/,
    ],
  ]) {
    it(`refuses ${refusal} before writing`, async () => {
      const { config, calls } = fakeNeon(setup);
      await assert.rejects(() => clearStripeIds(config, url), reason);
      assert.equal(wrote(calls), false);
    });
  }

  it("refuses without Neon credentials, whatever DATABASE_URL_UNPOOLED says", async () => {
    await assert.rejects(
      () => main({ DATABASE_URL_UNPOOLED: URL_ }),
      /NEON_API_KEY and NEON_PROJECT_ID are required/,
    );
  });
});

describe("clearPendingBranch", () => {
  const pending = { ...BRANCH, name: `${BRANCH.name}-stripe-pending` };

  it("clears, then gives the copy its final name", async () => {
    const { config, calls } = fakeNeon({ branch: pending });
    await clearPendingBranch(config, pending, URL_, BRANCH.name);
    const rename = calls.at(-1);
    assert.equal(rename.method, "PATCH");
    assert.equal(rename.pathname, "/api/v2/projects/proj/branches/br-copy");
    assert.deepEqual(JSON.parse(rename.init.body), {
      branch: { name: BRANCH.name },
    });
  });

  it("refuses a URL of another eligible copy before sending any SQL", async () => {
    const { config, calls } = fakeNeon({
      branch: { ...BRANCH, id: "br-other" },
      endpoints: [{ ...ENDPOINT, branch_id: "br-other" }],
    });
    await assert.rejects(
      () => clearPendingBranch(config, pending, URL_, BRANCH.name),
      /belongs to "preview\/gh-1-pr-2", not to "preview\/gh-1-pr-2-stripe-pending"/,
    );
    assert.equal(wrote(calls), false);
  });

  it("refuses a copy another run already renamed before sending any SQL", async () => {
    // Same id, but Neon now calls it by its final name: it may be in use.
    const { config, calls } = fakeNeon({ branch: BRANCH });
    await assert.rejects(
      () => clearPendingBranch(config, pending, URL_, BRANCH.name),
      /not to "preview\/gh-1-pr-2-stripe-pending"/,
    );
    assert.equal(wrote(calls), false);
  });

  it("refuses a branch that is not the pending copy", async () => {
    const { config, calls } = fakeNeon();
    await assert.rejects(
      () => clearPendingBranch(config, BRANCH, URL_, BRANCH.name),
      /not the pending copy/,
    );
    assert.equal(calls.length, 0);
  });
});
