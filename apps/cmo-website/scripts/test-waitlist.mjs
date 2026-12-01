import assert from "node:assert/strict";
import { createRequire } from "node:module";
import vm from "node:vm";
import { afterEach, beforeEach, test } from "vitest";
import clientSource from "../public/waitlist.js?raw";

const require = createRequire(import.meta.url);
const HANDLER_PATH = require.resolve("../api/waitlist.js");
const origFetch = globalThis.fetch;
const origApiKey = process.env.SOKOSUMI_API_KEY;

function loadFreshHandler() {
  delete require.cache[HANDLER_PATH];
  return require(HANDLER_PATH);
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

function tableResponse(columns = [
  { id: "col_email", name: "Email" },
  { id: "col_url", name: "URL" },
]) {
  return new Response(JSON.stringify({ data: { columns } }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  process.env.SOKOSUMI_API_KEY = "test-soko-key";
});

afterEach(() => {
  globalThis.fetch = origFetch;
  if (origApiKey === undefined) delete process.env.SOKOSUMI_API_KEY;
  else process.env.SOKOSUMI_API_KEY = origApiKey;
  delete require.cache[HANDLER_PATH];
});

test("rejects non-POST requests with 405 and no-store cache header", async () => {
  const handler = loadFreshHandler();
  const res = mockRes();
  await handler({ method: "GET" }, res);
  assert.equal(res.statusCode, 405);
  assert.deepEqual(res.body, { error: "Method not allowed" });
  assert.equal(res.headers["cache-control"], "private, no-store");
});

test("returns 400 for missing, invalid, or unparseable email", async () => {
  const handler = loadFreshHandler();
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    return tableResponse();
  };

  for (const body of [{}, { email: "" }, { email: "not-an-email" }, { email: "a@b" }, "{bad-json"]) {
    const res = mockRes();
    await handler({ method: "POST", body }, res);
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, { error: "Please enter a valid email." });
    assert.equal(res.headers["cache-control"], "private, no-store");
  }
  assert.equal(fetchCalls, 0);
});

test("returns 400 for invalid website domains", async () => {
  const handler = loadFreshHandler();
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    return tableResponse();
  };

  for (const website of ["localhost", "not-a-domain", "ftp://acme.com", "https://-bad.com"]) {
    const res = mockRes();
    await handler({ method: "POST", body: { email: "founder@acme.com", website } }, res);
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, { error: "Please enter a valid website, or leave it blank." });
  }
  assert.equal(fetchCalls, 0);
});

test("returns 503 when SOKOSUMI_API_KEY is unset", async () => {
  delete process.env.SOKOSUMI_API_KEY;
  const handler = loadFreshHandler();
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    return tableResponse();
  };

  const res = mockRes();
  await handler({ method: "POST", body: { email: "founder@acme.com" } }, res);
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body, { error: "Signups are paused for a moment. Please try again soon." });
  assert.equal(res.headers["cache-control"], "private, no-store");
  assert.equal(fetchCalls, 0);
});

test("inserts email-only signup and caches table column ids across warm calls", async () => {
  const handler = loadFreshHandler();
  const requests = [];

  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, method: init.method || "GET", headers: init.headers, body: init.body });
    if (url.endsWith("/drive/tables/01a111e2-9c09-7180-9552-44161a45e89d")) {
      return tableResponse();
    }
    return new Response(JSON.stringify({ data: { inserted: 1 } }), { status: 200 });
  };

  const first = mockRes();
  await handler({ method: "POST", body: JSON.stringify({ email: "  alice@acme.com  " }) }, first);
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.body, { ok: true });
  assert.equal(first.headers["cache-control"], "private, no-store");

  assert.equal(requests.length, 2);
  assert.equal(requests[0].method, "GET");
  assert.equal(requests[0].headers.Authorization, "Bearer test-soko-key");
  assert.equal(requests[0].headers["X-Organization-Slug"], "utxo");

  const firstInsert = JSON.parse(requests[1].body);
  assert.match(firstInsert.key, /^signup-\d+-[a-z0-9]+$/);
  assert.deepEqual(firstInsert.insert, [{ values: { col_email: "alice@acme.com" } }]);

  // Warm second call reuses cached columnIds (no GET table lookup) and normalizes bare domain.
  const second = mockRes();
  await handler({ method: "POST", body: { email: "bob@acme.com", website: "acme.com/blog" } }, second);
  assert.equal(second.statusCode, 200);
  assert.deepEqual(second.body, { ok: true });
  assert.equal(requests.length, 3);
  const secondInsert = JSON.parse(requests[2].body);
  assert.deepEqual(secondInsert.insert, [
    { values: { col_email: "bob@acme.com", col_url: "https://acme.com/blog" } },
  ]);
});

test("returns 502 on upstream error and resets cached column ids for subsequent retry", async () => {
  const handler = loadFreshHandler();
  let tableLookups = 0;
  let failRowInsert = true;

  globalThis.fetch = async (url) => {
    if (url.endsWith("/drive/tables/01a111e2-9c09-7180-9552-44161a45e89d")) {
      tableLookups++;
      return tableResponse();
    }
    if (failRowInsert) {
      return new Response(JSON.stringify({ error: "Upstream unavailable" }), { status: 500 });
    }
    return new Response(JSON.stringify({ data: { inserted: 1 } }), { status: 200 });
  };

  const failed = mockRes();
  await handler({ method: "POST", body: { email: "retry@acme.com", website: "https://retry.co" } }, failed);
  assert.equal(failed.statusCode, 502);
  assert.deepEqual(failed.body, { error: "Could not save your signup. Please try again." });
  assert.equal(tableLookups, 1);

  failRowInsert = false;
  const recovered = mockRes();
  await handler({ method: "POST", body: { email: "retry@acme.com", website: "https://retry.co" } }, recovered);
  assert.equal(recovered.statusCode, 200);
  assert.deepEqual(recovered.body, { ok: true });
  assert.equal(tableLookups, 2, "expected columnIds cache to reset after 502 failure");
});

test("client waitlist.js validates input, submits POST JSON, fires events, and scrolls smoothly", async () => {
  const makeClassList = () => {
    const set = new Set();
    return {
      add: (...names) => names.forEach((n) => set.add(n)),
      remove: (...names) => names.forEach((n) => set.delete(n)),
      toggle: (name, force) => (force === undefined ? (set.has(name) ? set.delete(name) : set.add(name)) : force ? set.add(name) : set.delete(name)),
      contains: (name) => set.has(name),
    };
  };
  const makeEl = (tag) => {
    const attrs = new Map();
    const handlers = new Map();
    const el = {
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
    return el;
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
  const wrap = makeEl("div");
  wrap.querySelector = (sel) => (sel === "[data-waitlist-msg]" ? msg : null);
  form.closest = () => wrap;

  const dispatched = [];
  const gaEvents = [];
  const docHandlers = new Map();
  const document = {
    activeElement: null,
    addEventListener: (name, fn) => docHandlers.set(name, fn),
    dispatchEvent: (ev) => dispatched.push(ev),
    querySelectorAll: (sel) => (sel === "[data-waitlist]" ? [form] : []),
    getElementById: (id) => (id === "waitlist" ? form : null),
  };
  const fetchCalls = [];
  const fetch = async (url, init) => {
    fetchCalls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  class CustomEvent {
    constructor(type) {
      this.type = type;
    }
  }
  const window = {
    gtag: (...args) => gaEvents.push(args),
    matchMedia: () => ({ matches: false }),
  };

  vm.runInNewContext(clientSource, { window, document, fetch, CustomEvent, URL });

  // Initial aria-invalid="false"
  assert.equal(email.getAttribute("aria-invalid"), "false");

  // Smooth anchor scroll + email focus
  let prevented = false;
  docHandlers.get("click")({
    target: { closest: () => ({}) },
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(wrap.scrolled)), { behavior: "smooth", block: "center" });
  assert.equal(email.focused, true);

  // Invalid email blocked client-side before fetch
  email.value = "bad";
  await form.trigger("submit", { preventDefault() {} });
  assert.equal(fetchCalls.length, 0);
  assert.equal(email.getAttribute("aria-invalid"), "true");
  assert.equal(email.getAttribute("aria-describedby"), "hero-waitlist-msg");
  assert.equal(msg.classList.contains("is-err"), true);

  // Invalid website blocked client-side before fetch
  email.value = "team@acme.com";
  await email.trigger("input");
  website.value = "not-a-domain";
  await form.trigger("submit", { preventDefault() {} });
  assert.equal(fetchCalls.length, 0);
  assert.equal(website.getAttribute("aria-invalid"), "true");
  assert.equal(msg.classList.contains("is-err"), true);

  // Valid submit posts JSON, fires events, and resets form
  website.value = "acme.com";
  await website.trigger("input");
  await form.trigger("submit", { preventDefault() {} });
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, "/api/waitlist");
  assert.deepEqual(JSON.parse(fetchCalls[0].init.body), { email: "team@acme.com", website: "acme.com" });
  assert.equal(submit.disabled, false);
  assert.equal(submit.textContent, "Join the waitlist");
  assert.equal(email.value, "");
  assert.equal(msg.classList.contains("is-ok"), true);
  assert.deepEqual(dispatched.map((e) => e.type), ["waitlist:joined"]);
  assert.deepEqual(JSON.parse(JSON.stringify(gaEvents)), [["event", "sign_up", { method: "waitlist" }]]);
});
