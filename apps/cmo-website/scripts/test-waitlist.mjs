import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, test } from "vitest";
import clientSource from "../public/waitlist.js?raw";

const require = createRequire(import.meta.url);
const origFetch = globalThis.fetch;
const origConsoleError = console.error;
const origApiKey = process.env.SOKOSUMI_API_KEY;

function clearApiCache() {
  try {
    delete require.cache[require.resolve("../api/_waitlist-lib.js")];
  } catch {}
  try {
    delete require.cache[require.resolve("../api/waitlist.js")];
  } catch {}
  try {
    delete require.cache[require.resolve("../api/waitlist-action.js")];
  } catch {}
  try {
    delete require.cache[require.resolve("../api/invite.js")];
  } catch {}
}

function loadFresh(mod) {
  clearApiCache();
  switch (mod) {
    case "../api/waitlist.js":
      return require("../api/waitlist.js");
    case "../api/waitlist-action.js":
      return require("../api/waitlist-action.js");
    case "../api/invite.js":
      return require("../api/invite.js");
    default:
      throw new Error(`Unexpected API module: ${mod}`);
  }
}

function mockRes() {
  const headers = {};
  let statusCode = null;
  let body = null;
  return {
    headers,
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    },
  };
}

const FULL_COLUMNS = [
  { id: "col_email", name: "Email", type: "email", options: [] },
  { id: "col_url", name: "URL", type: "url", options: [] },
  { id: "col_name", name: "Name", type: "text", options: [] },
  {
    id: "col_status",
    name: "Status",
    type: "single_select",
    options: ["waitlist", "vip_invited", "registered", "archived"],
  },
  { id: "col_ref", name: "Referral Code", type: "text", options: [] },
  { id: "col_refby", name: "Referred By", type: "text", options: [] },
  { id: "col_card", name: "Cuso Card", type: "text", options: [] },
  { id: "col_x", name: "Shared on X", type: "checkbox", options: [] },
  { id: "col_bonus", name: "Bonus Spots", type: "number", options: [] },
  { id: "col_vip", name: "VIP Token", type: "text", options: [] },
  { id: "col_invby", name: "Invited By", type: "text", options: [] },
  { id: "col_invrole", name: "Inviter Role", type: "text", options: [] },
  { id: "col_invav", name: "Inviter Avatar", type: "text", options: [] },
  { id: "col_vipnote", name: "VIP Note", type: "text", options: [] },
  { id: "col_claimed", name: "Claimed User ID", type: "text", options: [] },
];

function tableResponse(columns = FULL_COLUMNS) {
  return new Response(JSON.stringify({ data: { version: 1, columns } }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function queryResponse(rows = [], nextCursor = null) {
  return new Response(
    JSON.stringify({
      data: rows,
      meta: {
        timestamp: "2026-12-08T00:00:00.000Z",
        requestId: "req-test",
        pagination: {
          cursor: null,
          limit: 100,
          total: rows.length,
          nextCursor,
        },
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

beforeEach(() => {
  process.env.SOKOSUMI_API_KEY = "test-soko-key";
});

afterEach(() => {
  globalThis.fetch = origFetch;
  console.error = origConsoleError;
  if (origApiKey === undefined) delete process.env.SOKOSUMI_API_KEY;
  else process.env.SOKOSUMI_API_KEY = origApiKey;
  clearApiCache();
});

test("rejects unsupported methods on /api/waitlist with 405, Allow: GET, POST, and no-store", async () => {
  const handler = loadFresh("../api/waitlist.js");
  const res = mockRes();
  await handler({ method: "PUT" }, res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, "GET, POST");
  assert.equal(res.headers["cache-control"], "private, no-store");
  assert.deepEqual(res.body, { error: "Method not allowed" });
});

test("returns 400 for missing, overlong, control-char, or invalid email", async () => {
  const handler = loadFresh("../api/waitlist.js");
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    return tableResponse();
  };

  const tooLongEmail = `${"a".repeat(312)}@acme.com`;
  for (const body of [
    {},
    { email: "" },
    { email: "not-an-email" },
    { email: "a@b" },
    { email: tooLongEmail },
    { email: "alice\u0007@acme.com" },
    { email: "alice\n@acme.com" },
    "{bad-json",
  ]) {
    const res = mockRes();
    await handler({ method: "POST", body }, res);
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, { error: "Please enter a valid email." });
    assert.equal(res.headers["cache-control"], "private, no-store");
  }
  assert.equal(fetchCalls, 0);
});

test("returns 400 for invalid, credentialed, control-char, or oversized websites", async () => {
  const handler = loadFresh("../api/waitlist.js");
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    return tableResponse();
  };

  const oversizedWebsite = `https://acme.com/${"x".repeat(2040)}`;
  for (const website of [
    "localhost",
    "not-a-domain",
    "ftp://acme.com",
    "https://-bad.com",
    "user:pass@example.com",
    "https://user:pass@example.com",
    "https://user@example.com",
    "acme.com/\u0000bad",
    "acme.com\x7f",
    oversizedWebsite,
  ]) {
    const res = mockRes();
    await handler({ method: "POST", body: { email: "founder@acme.com", website } }, res);
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, { error: "Please enter a valid website, or leave it blank." });
  }
  assert.equal(fetchCalls, 0);
});

test("returns 503 when SOKOSUMI_API_KEY is missing or whitespace-only without logging visitor PII", async () => {
  const logged = [];
  console.error = (...args) => logged.push(args.join(" "));

  for (const keyValue of [undefined, "", "   \t\n "]) {
    if (keyValue === undefined) delete process.env.SOKOSUMI_API_KEY;
    else process.env.SOKOSUMI_API_KEY = keyValue;

    const handler = loadFresh("../api/waitlist.js");
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls++;
      return tableResponse();
    };

    const res = mockRes();
    await handler({ method: "POST", body: { email: "secret-visitor@acme.com" } }, res);
    assert.equal(res.statusCode, 503);
    assert.deepEqual(res.body, { error: "Signups are paused for a moment. Please try again soon." });
    assert.equal(res.headers["cache-control"], "private, no-store");
    assert.equal(fetchCalls, 0);
  }

  assert.equal(logged.length, 3);
  for (const line of logged) {
    assert.equal(line.includes("secret-visitor@acme.com"), false, "503 log must not leak visitor email");
  }
});

test("inserts email-only, canonical URLs, IDN/punycode domains, deduplicates emails, tracks referrals, and caches columns", async () => {
  process.env.SOKOSUMI_API_KEY = "  trimmed-soko-key  ";
  const handler = loadFresh("../api/waitlist.js");
  const requests = [];
  const storedRows = [];

  globalThis.fetch = async (url, init = {}) => {
    requests.push({
      url,
      method: init.method || "GET",
      headers: init.headers,
      body: init.body,
      hasSignal: init.signal instanceof AbortSignal,
    });
    if (url.endsWith("/drive/tables/01a111e2-9c09-7180-9552-44161a45e89d")) {
      return tableResponse(FULL_COLUMNS);
    }
    if (url.endsWith("/query")) {
      return queryResponse(storedRows);
    }
    const payload = JSON.parse(init.body);
    const created = (payload.insert || []).map((item, i) => {
      const row = {
        id: `row-${storedRows.length + i + 1}`,
        version: 1,
        createdAt: new Date(1_700_000_000_000 + storedRows.length * 1000).toISOString(),
        values: item.values,
      };
      storedRows.push(row);
      return row;
    });
    return new Response(JSON.stringify({ data: { rows: created } }), { status: 200 });
  };

  // First signup (email only)
  const first = mockRes();
  await handler({ method: "POST", body: JSON.stringify({ email: "  alice@acme.com  " }) }, first);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.ok, true);
  assert.equal(first.body.position, 1);
  assert.equal(first.body.totalWaitlist, 1);
  assert.match(first.body.referralCode, /^[a-f0-9]{8}$/);
  assert.equal(first.headers["cache-control"], "private, no-store");
  assert.equal(requests[0].headers.Authorization, "Bearer trimmed-soko-key");
  assert.equal(requests[0].headers["X-Organization-Slug"], "utxo");

  const aliceCode = first.body.referralCode;

  // Duplicate signup returns existing code idempotently without inserting a second row
  const dup = mockRes();
  await handler({ method: "POST", body: { email: "ALICE@ACME.COM" } }, dup);
  assert.equal(dup.statusCode, 200);
  assert.equal(dup.body.referralCode, aliceCode);
  assert.equal(storedRows.length, 1);

  // Second signup with IDN domain and referral code from Alice
  const second = mockRes();
  await handler(
    {
      method: "POST",
      body: { email: "hans@münchen.de", website: "münchen.de", referredBy: aliceCode },
    },
    second,
  );
  assert.equal(second.statusCode, 200);
  assert.equal(second.body.totalWaitlist, 2);
  assert.equal(second.body.referredBy, true);
  assert.equal(second.body.bonusSpots, 25);
  assert.equal(second.body.totalBoost, 25);
  assert.equal(storedRows[1].values.col_url, "https://xn--mnchen-3ya.de/");
  assert.equal(storedRows[1].values.col_refby, aliceCode);
  assert.equal(storedRows[1].values.col_bonus, 25);

  // GET status for Alice reflects her 1 referral (+25 boost)
  const statusRes = mockRes();
  await handler({ method: "GET", url: `/api/waitlist?code=${aliceCode}` }, statusRes);
  assert.equal(statusRes.statusCode, 200);
  assert.equal(statusRes.body.referralCount, 1);
  assert.equal(statusRes.body.referralBoost, 25);

  // GET public stats returns totalWaitlist
  const statsRes = mockRes();
  await handler({ method: "GET", url: "/api/waitlist?stats=1" }, statsRes);
  assert.equal(statsRes.statusCode, 200);
  assert.deepEqual(statsRes.body, { ok: true, totalWaitlist: 2, alreadyIn: 0 });

  // Table metadata was fetched only once (cached)
  const tableGets = requests.filter(
    (r) => r.method === "GET" && r.url.endsWith("/01a111e2-9c09-7180-9552-44161a45e89d"),
  );
  assert.equal(tableGets.length, 1);
});

test("enforces one-shot Cuso draw and idempotent X share boost via /api/waitlist-action", async () => {
  const actionHandler = loadFresh("../api/waitlist-action.js");
  const rows = [
    {
      id: "row-1",
      version: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      values: { col_email: "first@acme.com", col_status: "waitlist", col_ref: "code1111" },
    },
    {
      id: "row-2",
      version: 1,
      createdAt: "2026-01-02T00:00:00.000Z",
      values: { col_email: "second@acme.com", col_status: "waitlist", col_ref: "code2222" },
    },
  ];
  let patchCount = 0;

  globalThis.fetch = async (url, init = {}) => {
    if (url.endsWith("/01a111e2-9c09-7180-9552-44161a45e89d")) return tableResponse(FULL_COLUMNS);
    if (url.endsWith("/query")) return queryResponse(rows);
    if (url.endsWith("/rows")) {
      const body = JSON.parse(init.body);
      for (const p of body.patch || []) {
        patchCount++;
        const target = rows.find((r) => r.id === p.id);
        Object.assign(target.values, p.values);
        target.version++;
      }
      return new Response(JSON.stringify({ data: { rows } }), { status: 200 });
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  // First draw succeeds, boosts second@acme.com ahead of first@acme.com (#2 -> #1)
  const draw1 = mockRes();
  await actionHandler({ method: "POST", body: { action: "draw", code: "code2222" } }, draw1);
  assert.equal(draw1.statusCode, 200);
  assert.equal(draw1.body.alreadyDrawn, false);
  assert.ok(draw1.body.cusoCard?.id);
  assert.equal(draw1.body.position, 1);
  assert.equal(patchCount, 1);

  const lockedCardId = draw1.body.cusoCard.id;

  // Second draw is refused (returns exact same locked card, zero new writes)
  const draw2 = mockRes();
  await actionHandler({ method: "POST", body: { action: "draw", code: "code2222" } }, draw2);
  assert.equal(draw2.statusCode, 200);
  assert.equal(draw2.body.alreadyDrawn, true);
  assert.equal(draw2.body.cusoCard.id, lockedCardId);
  assert.equal(patchCount, 1);

  // Share on X applies +50 boost once
  const share1 = mockRes();
  await actionHandler({ method: "POST", body: { action: "share_x", code: "code2222" } }, share1);
  assert.equal(share1.statusCode, 200);
  assert.equal(share1.body.sharedOnX, true);
  assert.equal(share1.body.xBoost, 50);
  assert.equal(patchCount, 2);

  // Repeating share_x does not write again
  const share2 = mockRes();
  await actionHandler({ method: "POST", body: { action: "share_x", code: "code2222" } }, share2);
  assert.equal(share2.statusCode, 200);
  assert.equal(patchCount, 2);
});

test("counts invited and registered people as already in, and nobody else", async () => {
  const handler = loadFresh("../api/waitlist.js");
  const rows = ["waitlist", "vip_invited", "vip_invited", "registered", "archived"].map(
    (status, index) => ({
      id: `row-${index}`,
      version: 1,
      createdAt: `2026-01-0${index + 1}T00:00:00.000Z`,
      values: { col_email: `person${index}@startup.io`, col_status: status },
    }),
  );
  globalThis.fetch = async (url) => {
    if (url.endsWith("/01a111e2-9c09-7180-9552-44161a45e89d")) return tableResponse(FULL_COLUMNS);
    if (url.endsWith("/query")) return queryResponse(rows);
    throw new Error(`Unexpected URL ${url}`);
  };

  const res = mockRes();
  await handler({ method: "GET", url: "/api/waitlist?stats=1" }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, totalWaitlist: 1, alreadyIn: 3 });
});

test("resolves and claims VIP skip-the-waitlist invitations via /api/invite", async () => {
  const inviteHandler = loadFresh("../api/invite.js");
  const rows = [
    {
      id: "row-vip",
      version: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      values: {
        col_email: "alex@startup.io",
        col_name: "Alex",
        col_status: "vip_invited",
        col_vip: "vip-alex-99",
        col_invby: "Patrick Tobler",
        col_invrole: "Co-founder, CMO.XYZ",
        col_invav: "/assets/patrick-tobler.webp",
      },
    },
    ...["waitlist", "registered", "vip_invited", "archived"].map((status, index) => ({
      id: `row-${index}`,
      version: 1,
      createdAt: `2026-01-0${index + 2}T00:00:00.000Z`,
      values: { col_email: `person${index}@startup.io`, col_status: status },
    })),
  ];

  globalThis.fetch = async (url, init = {}) => {
    if (url.endsWith("/01a111e2-9c09-7180-9552-44161a45e89d")) return tableResponse(FULL_COLUMNS);
    if (url.endsWith("/query")) return queryResponse(rows);
    if (url.endsWith("/rows")) {
      const body = JSON.parse(init.body);
      for (const p of body.patch || []) {
        const target = rows.find((r) => r.id === p.id);
        Object.assign(target.values, p.values);
        target.version++;
      }
      return new Response(JSON.stringify({ data: { rows } }), { status: 200 });
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const getRes = mockRes();
  await inviteHandler({ method: "GET", url: "/api/invite?token=vip-alex-99" }, getRes);
  assert.equal(getRes.statusCode, 200);
  assert.equal(getRes.body.name, "Alex");
  assert.equal(getRes.body.invitedBy, "Patrick Tobler");
  assert.equal(getRes.body.inviterAvatar, "/assets/patrick-tobler.webp");
  // Everyone who joined, not only those still waiting.
  assert.equal(getRes.body.totalWaitlist, 4);

  const claimRes = mockRes();
  await inviteHandler({ method: "POST", body: { token: "vip-alex-99" } }, claimRes);
  assert.equal(claimRes.statusCode, 200);
  assert.equal(claimRes.body.redirectUrl, "https://app.cmo.xyz/signup?vip=vip-alex-99");

  // Once claimed by a user in Core, GET returns 410 Gone (on the next read
  // of the table: a warm instance reuses its rows for a few seconds).
  rows[0].values.col_claimed = "user-alex";
  const usedRes = mockRes();
  await loadFresh("../api/invite.js")(
    { method: "GET", url: "/api/invite?token=vip-alex-99" },
    usedRes,
  );
  assert.equal(usedRes.statusCode, 410);
});

test("an invite email's burst of opens reads the table once and waits out the API's rate limit", async () => {
  const inviteHandler = loadFresh("../api/invite.js");
  process.env.SOKOSUMI_API_KEY = "k";
  let queries = 0;
  let limited = 1;
  globalThis.fetch = async (url) => {
    if (url.endsWith("/query")) {
      queries++;
      if (limited-- > 0) {
        return new Response(
          JSON.stringify({ error: "TooManyRequests", retryAfterSeconds: 0.01 }),
          { status: 429 },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "r1",
              values: { col_email: "a@b.co", col_status: "vip_invited", col_token: "vip-burst-1" },
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        data: {
          version: 1,
          columns: [
            { id: "col_email", name: "Email", type: "text" },
            { id: "col_status", name: "Status", type: "select" },
            { id: "col_token", name: "VIP Token", type: "text" },
          ],
        },
      }),
      { status: 200 },
    );
  };
  const opens = await Promise.all(
    [1, 2, 3, 4, 5].map(async () => {
      const res = mockRes();
      await inviteHandler({ method: "GET", url: "/api/invite?token=vip-burst-1" }, res);
      return res.statusCode;
    }),
  );
  assert.deepEqual(opens, [200, 200, 200, 200, 200]);
  // One 429, then one read shared by all five.
  assert.equal(queries, 2);
});

test("returns 502 on upstream error/timeout, clips logged error detail to 240 chars, and resets cache", async () => {
  const logged = [];
  console.error = (...args) => logged.push(args.map(String).join(" "));

  const handler = loadFresh("../api/waitlist.js");
  let tableLookups = 0;
  let mode = "http500";

  globalThis.fetch = async (url) => {
    if (url.endsWith("/drive/tables/01a111e2-9c09-7180-9552-44161a45e89d")) {
      tableLookups++;
      return tableResponse(FULL_COLUMNS);
    }
    if (url.endsWith("/query")) {
      return queryResponse([]);
    }
    if (mode === "http500") {
      return new Response(JSON.stringify({ error: "X".repeat(500) }), { status: 500 });
    }
    if (mode === "timeout") {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }
    return new Response(JSON.stringify({ data: { rows: [] } }), { status: 200 });
  };

  const failed = mockRes();
  await handler({ method: "POST", body: { email: "retry@acme.com", website: "https://retry.co" } }, failed);
  assert.equal(failed.statusCode, 502);
  assert.deepEqual(failed.body, { error: "Could not save your signup. Please try again." });
  assert.equal(tableLookups, 1);
  assert.ok(logged[0].length < 280, "error log line should clip upstream body <= 240 chars");

  mode = "timeout";
  const timedOut = mockRes();
  await handler({ method: "POST", body: { email: "retry@acme.com" } }, timedOut);
  assert.equal(timedOut.statusCode, 502);
  assert.equal(tableLookups, 2);

  mode = "ok";
  const recovered = mockRes();
  await handler({ method: "POST", body: { email: "retry@acme.com", website: "https://retry.co" } }, recovered);
  assert.equal(recovered.statusCode, 200);
  assert.equal(recovered.body.ok, true);
  assert.equal(tableLookups, 3, "expected columnIds cache to reset after 502 failure");
});

test("client waitlist.js validates inputs, forwards ?ref= code, fires events, and redirects to /waitlist/", async () => {
  const makeClassList = () => {
    const set = new Set();
    return {
      add: (...names) => names.forEach((n) => set.add(n)),
      remove: (...names) => names.forEach((n) => set.delete(n)),
      toggle: (name, force) =>
        force === undefined ? (set.has(name) ? set.delete(name) : set.add(name)) : force ? set.add(name) : set.delete(name),
      contains: (name) => set.has(name),
    };
  };
  const makeEl = (tag) => {
    const attrs = new Map();
    const handlers = new Map();
    return {
      tagName: tag.toUpperCase(),
      value: "",
      textContent: "",
      disabled: false,
      dataset: {},
      classList: makeClassList(),
      focused: false,
      scrolled: null,
      children: [],
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      removeAttribute: (k) => attrs.delete(k),
      addEventListener: (name, fn) => handlers.set(name, fn),
      async trigger(name, event = {}) {
        const fn = handlers.get(name);
        if (fn) return await fn(event);
      },
      focus() {
        this.focused = true;
        document.activeElement = this;
      },
      scrollIntoView(opts) {
        this.scrolled = opts;
      },
      contains(other) {
        return other === this || this.children.includes(other);
      },
    };
  };

  const email = makeEl("input");
  email.dataset.error = "hero-waitlist-msg";
  const website = makeEl("input");
  website.dataset.error = "hero-waitlist-msg";
  const submit = makeEl("button");
  submit.textContent = "Join the waitlist";
  const msg = makeEl("p");
  const form = makeEl("form");
  form.children = [email, website, submit];
  form.getAttribute = (k) => (k === "data-endpoint" ? "/api/waitlist" : null);
  form.querySelector = (sel) => {
    if (sel === 'input[type="email"]') return email;
    if (sel === 'input[name="website"]') return website;
    if (sel === 'button[type="submit"]') return submit;
    return null;
  };
  form.reset = () => {
    email.value = "";
    website.value = "";
  };
  const panel = { getBoundingClientRect: () => ({ top: 400 }) };
  const wrap = makeEl("div");
  wrap.getBoundingClientRect = () => ({ top: 280, height: 200, bottom: 480 });
  website.matches = (selector) => selector === "[data-waitlist] input";
  website.closest = () => wrap;
  website.getBoundingClientRect = () => ({ top: 340, bottom: 388 });
  wrap.querySelector = (sel) => (sel === "[data-waitlist-msg]" ? msg : null);
  form.closest = () => wrap;

  const dispatched = [];
  const gaEvents = [];
  const redirects = [];
  const storage = new Map();
  const docHandlers = new Map();
  const document = {
    activeElement: null,
    addEventListener: (name, fn) => docHandlers.set(name, fn),
    dispatchEvent: (ev) => dispatched.push(ev),
    querySelector: (sel) => (sel === ".cookie-panel" ? panel : null),
    querySelectorAll: (sel) => (sel === "[data-waitlist]" ? [form] : []),
    getElementById: (id) => (id === "waitlist" ? form : null),
  };
  const fetchCalls = [];
  const fetch = async (url, init) => {
    fetchCalls.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, referralCode: "abc12345", position: 12 }),
    };
  };
  class CustomEvent {
    constructor(type) {
      this.type = type;
    }
  }
  const viewport = makeEl("div");
  viewport.height = 568;
  const window = {
    visualViewport: viewport,
    gtag: (...args) => gaEvents.push(args),
    matchMedia: () => ({ matches: false }),
    location: { search: "?ref=friend99", assign: (url) => redirects.push(url) },
    sessionStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
    },
  };

  vm.runInNewContext(clientSource, {
    window,
    document,
    fetch,
    CustomEvent,
    URL,
    URLSearchParams,
  });

  website.focus();
  await form.trigger("focusin");
  assert.equal(wrap.scrolled.block, "nearest");
  viewport.height = 190;
  await viewport.trigger("resize");
  assert.equal(website.scrolled.block, "nearest");

  // Moving focus back to email must not replace its error with the website blur error.
  email.value = "bad";
  website.value = "invalid";
  await form.trigger("submit", { preventDefault() {} });
  await website.trigger("blur");
  assert.equal(fetchCalls.length, 0);
  assert.equal(document.activeElement, email);
  assert.equal(msg.textContent, "Please enter a valid email.");
  website.value = "";
  await website.trigger("input");
  assert.equal(msg.textContent, "Please enter a valid email.");
  email.value = "team@acme.com";
  await email.trigger("input");
  assert.equal(msg.textContent, "");
  website.value = "invalid";
  await form.trigger("submit", { preventDefault() {} });
  assert.equal(document.activeElement, website);
  assert.equal(msg.textContent, "Please enter a valid website, or leave it blank.");
  assert.equal(fetchCalls.length, 0);

  // Valid submit sends referredBy and redirects to /waitlist/?code=abc12345
  email.value = "team@acme.com";
  website.value = "münchen.de";
  await form.trigger("submit", { preventDefault() {} });
  assert.equal(fetchCalls.length, 1);
  assert.deepEqual(JSON.parse(fetchCalls[0].init.body), {
    email: "team@acme.com",
    website: "münchen.de",
    referredBy: "friend99",
  });
  assert.deepEqual(redirects, ["/waitlist/?code=abc12345"]);
  assert.deepEqual(dispatched.map((e) => e.type), ["waitlist:joined"]);
  assert.deepEqual(JSON.parse(JSON.stringify(gaEvents)), [["event", "sign_up", { method: "waitlist" }]]);
});

test("Series 01 Cuso trading card catalog has 16 complete cards summing to 100% pull odds with existing artwork", () => {
  const { CUSO_CARDS } = require("../api/_waitlist-lib.js");
  assert.equal(CUSO_CARDS.length, 16);
  const totalPct = CUSO_CARDS.reduce((sum, c) => sum + c.rarityPct, 0);
  assert.equal(totalPct, 100);
  const ids = new Set();
  for (const card of CUSO_CARDS) {
    assert.ok(!ids.has(card.id), `duplicate card id: ${card.id}`);
    ids.add(card.id);
    assert.ok(card.move && card.trait && card.role && card.number);
    assert.ok(
      card.stats &&
        card.stats.reach > 0 &&
        card.stats.hooks > 0 &&
        card.stats.roas > 0 &&
        card.stats.chaos > 0,
    );
    const artFile = path.resolve(
      process.cwd(),
      "public",
      card.art.replace(/^\/+/, ""),
    );
    assert.ok(fs.existsSync(artFile), `missing card artwork: ${artFile}`);
  }
});

test("queryAllRows follows Core meta.pagination.nextCursor so signups past row 100 can draw cards and load status", async () => {
  const waitlistHandler = loadFresh("../api/waitlist.js");
  const actionHandler = loadFresh("../api/waitlist-action.js");

  const page1Row = {
    id: "row-100",
    version: 1,
    createdAt: "2026-12-01T10:00:00.000Z",
    values: {
      col_email: "early@acme.com",
      col_status: "waitlist",
      col_ref: "early100",
    },
  };
  const page2Row = {
    id: "row-101",
    version: 1,
    createdAt: "2026-12-08T00:11:00.000Z",
    values: {
      col_email: "late@acme.com",
      col_status: "waitlist",
      col_ref: "late0101",
    },
  };

  const queryCursors = [];
  const patchedPayloads = [];

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith("/query")) {
      const body = JSON.parse(init.body || "{}");
      queryCursors.push(body.cursor ?? null);
      if (!body.cursor) return queryResponse([page1Row], "row-100");
      if (body.cursor === "row-100") return queryResponse([page2Row], null);
      return queryResponse([], null);
    }
    if (u.endsWith("/rows") && init.method === "POST") {
      patchedPayloads.push(JSON.parse(init.body || "{}"));
      return new Response(JSON.stringify({ data: { rows: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return tableResponse();
  };

  // GET /api/waitlist?code=late0101 finds row on page 2
  const getRes = mockRes();
  await waitlistHandler({ method: "GET", query: { code: "late0101" } }, getRes);
  assert.equal(getRes.statusCode, 200);
  assert.equal(getRes.body.referralCode, "late0101");
  assert.equal(getRes.body.totalWaitlist, 2);
  assert.equal(getRes.body.position, 2);
  assert.deepEqual(queryCursors, [null, "row-100"]);

  // POST /api/waitlist-action draw finds row on page 2 instead of 404
  const drawRes = mockRes();
  await actionHandler(
    { method: "POST", body: { action: "draw", code: "late0101" } },
    drawRes,
  );
  assert.equal(drawRes.statusCode, 200);
  assert.equal(drawRes.body.referralCode, "late0101");
  assert.ok(drawRes.body.cusoCard?.id);
  assert.equal(patchedPayloads.length, 1);
  assert.equal(patchedPayloads[0].patch[0].id, "row-101");
});
