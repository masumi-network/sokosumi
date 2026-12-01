import assert from "node:assert/strict";
import { createRequire } from "node:module";
import vm from "node:vm";
import { afterEach, beforeEach, test } from "vitest";
import clientSource from "../public/waitlist.js?raw";

const require = createRequire(import.meta.url);
const HANDLER_PATH = require.resolve("../api/waitlist.js");
const origFetch = globalThis.fetch;
const origConsoleError = console.error;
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
  console.error = origConsoleError;
  if (origApiKey === undefined) delete process.env.SOKOSUMI_API_KEY;
  else process.env.SOKOSUMI_API_KEY = origApiKey;
  delete require.cache[HANDLER_PATH];
});

test("rejects non-POST requests with 405, Allow: POST, and no-store cache header", async () => {
  const handler = loadFreshHandler();
  const res = mockRes();
  await handler({ method: "GET" }, res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, "POST");
  assert.equal(res.headers["cache-control"], "private, no-store");
  assert.deepEqual(res.body, { error: "Method not allowed" });
});

test("returns 400 for missing, overlong, control-char, or invalid email", async () => {
  const handler = loadFreshHandler();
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
  const handler = loadFreshHandler();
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

    const handler = loadFreshHandler();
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

test("inserts email-only, canonical URLs, IDN/punycode/double-hyphen domains, and caches columns", async () => {
  process.env.SOKOSUMI_API_KEY = "  trimmed-soko-key  ";
  const handler = loadFreshHandler();
  const requests = [];

  globalThis.fetch = async (url, init = {}) => {
    requests.push({
      url,
      method: init.method || "GET",
      headers: init.headers,
      body: init.body,
      hasSignal: init.signal instanceof AbortSignal,
    });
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
  assert.equal(requests[0].hasSignal, true);
  assert.equal(requests[0].headers.Authorization, "Bearer trimmed-soko-key");
  assert.equal(requests[0].headers["X-Organization-Slug"], "utxo");

  const firstInsert = JSON.parse(requests[1].body);
  assert.match(firstInsert.key, /^signup-\d+-[a-z0-9]+$/);
  assert.deepEqual(firstInsert.insert, [{ values: { col_email: "alice@acme.com" } }]);

  // Warm call reuses cached columnIds and stores canonical parsed.href.
  const second = mockRes();
  await handler({ method: "POST", body: { email: "bob@acme.com", website: "acme.com" } }, second);
  assert.equal(second.statusCode, 200);
  assert.deepEqual(second.body, { ok: true });
  assert.equal(requests.length, 3);
  assert.equal(requests[2].hasSignal, true);
  assert.deepEqual(JSON.parse(requests[2].body).insert, [
    { values: { col_email: "bob@acme.com", col_url: "https://acme.com/" } },
  ]);

  // IDN / punycode domain normalizes cleanly to canonical punycode URL.
  const third = mockRes();
  await handler({ method: "POST", body: { email: "hans@münchen.de", website: "münchen.de" } }, third);
  assert.equal(third.statusCode, 200);
  assert.deepEqual(third.body, { ok: true });
  assert.equal(requests.length, 4);
  assert.deepEqual(JSON.parse(requests[3].body).insert, [
    { values: { col_email: "hans@münchen.de", col_url: "https://xn--mnchen-3ya.de/" } },
  ]);

  // Double-hyphen label and punycode TLD pass cleanly.
  const fourth = mockRes();
  await handler(
    { method: "POST", body: { email: "dev@foo.bar", website: "foo--bar.xn--p1ai/path" } },
    fourth,
  );
  assert.equal(fourth.statusCode, 200);
  assert.deepEqual(JSON.parse(requests[4].body).insert, [
    { values: { col_email: "dev@foo.bar", col_url: "https://foo--bar.xn--p1ai/path" } },
  ]);
});

test("returns 502 on upstream error/timeout, clips logged error detail to 240 chars, and resets cache", async () => {
  const logged = [];
  console.error = (...args) => logged.push(args.map(String).join(" "));

  const handler = loadFreshHandler();
  let tableLookups = 0;
  let mode = "http500";

  globalThis.fetch = async (url) => {
    if (url.endsWith("/drive/tables/01a111e2-9c09-7180-9552-44161a45e89d")) {
      tableLookups++;
      return tableResponse();
    }
    if (mode === "http500") {
      return new Response(JSON.stringify({ error: "X".repeat(500) }), { status: 500 });
    }
    if (mode === "timeout") {
      const err = new DOMException("The operation was aborted due to timeout", "TimeoutError");
      throw err;
    }
    return new Response(JSON.stringify({ data: { inserted: 1 } }), { status: 200 });
  };

  const failed = mockRes();
  await handler({ method: "POST", body: { email: "retry@acme.com", website: "https://retry.co" } }, failed);
  assert.equal(failed.statusCode, 502);
  assert.deepEqual(failed.body, { error: "Could not save your signup. Please try again." });
  assert.equal(tableLookups, 1);
  assert.ok(logged[0].length < 280, "error log line should clip upstream body <= 240 chars");

  // Upstream timeout also returns 502 and leaves column cache cleared.
  mode = "timeout";
  const timedOut = mockRes();
  await handler({ method: "POST", body: { email: "retry@acme.com" } }, timedOut);
  assert.equal(timedOut.statusCode, 502);
  assert.deepEqual(timedOut.body, { error: "Could not save your signup. Please try again." });
  assert.equal(tableLookups, 2);

  // Subsequent recovery re-fetches columns because cache was reset on failure.
  mode = "ok";
  const recovered = mockRes();
  await handler({ method: "POST", body: { email: "retry@acme.com", website: "https://retry.co" } }, recovered);
  assert.equal(recovered.statusCode, 200);
  assert.deepEqual(recovered.body, { ok: true });
  assert.equal(tableLookups, 3, "expected columnIds cache to reset after 502 failure");
});

test("client waitlist.js enforces length/control-char/IDN/credential rules, submits POST JSON, fires events, and scrolls", async () => {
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

  // Oversized & control-char email blocked client-side before fetch
  for (const badEmail of ["bad", `${"a".repeat(312)}@acme.com`, "a\u0007@acme.com"]) {
    email.value = badEmail;
    await form.trigger("submit", { preventDefault() {} });
    assert.equal(fetchCalls.length, 0);
    assert.equal(email.getAttribute("aria-invalid"), "true");
    assert.equal(email.getAttribute("aria-describedby"), "hero-waitlist-msg");
    assert.equal(msg.classList.contains("is-err"), true);
  }

  // Invalid, oversized, credentialed, or control-char website blocked client-side before fetch
  email.value = "team@acme.com";
  await email.trigger("input");
  for (const badUrl of [
    "not-a-domain",
    "user:pass@example.com",
    `https://acme.com/${"x".repeat(2040)}`,
    "acme.com/\u0007",
  ]) {
    website.value = badUrl;
    await form.trigger("submit", { preventDefault() {} });
    assert.equal(fetchCalls.length, 0);
    assert.equal(website.getAttribute("aria-invalid"), "true");
    assert.equal(msg.classList.contains("is-err"), true);
  }

  // Valid submit with IDN / double-hyphen domain posts JSON, fires events, and resets form
  website.value = "münchen.de";
  await website.trigger("input");
  await form.trigger("submit", { preventDefault() {} });
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, "/api/waitlist");
  assert.deepEqual(JSON.parse(fetchCalls[0].init.body), { email: "team@acme.com", website: "münchen.de" });
  assert.equal(submit.disabled, false);
  assert.equal(submit.textContent, "Join the waitlist");
  assert.equal(email.value, "");
  assert.equal(msg.classList.contains("is-ok"), true);
  assert.deepEqual(dispatched.map((e) => e.type), ["waitlist:joined"]);
  assert.deepEqual(JSON.parse(JSON.stringify(gaEvents)), [["event", "sign_up", { method: "waitlist" }]]);
});
