// Serverless function (Vercel) - adds each waitlist signup as a row in the
// "CMO.xyz Waiting List" table on Sokosumi (utxo organization).
//
// Required env var (Vercel -> Project -> Settings -> Environment Variables):
//   SOKOSUMI_API_KEY   a Sokosumi API key with access to that table
// The key never reaches the browser.

const API = "https://api.sokosumi.com/v1";
const ORG_SLUG = "utxo";
const TABLE_ID = "01a111e2-9c09-7180-9552-44161a45e89d";
const CTRL_RE = /[\u0000-\u001f\u007f]/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_RE =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i;
const UPSTREAM_TIMEOUT_MS = 8_000;

// Column ids, looked up by name once and cached across warm invocations.
let columnIds = null; // { Email: "...", URL: "..." }

async function soko(path, apiKey, opts = {}) {
  const res = await fetch(API + path, {
    ...opts,
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "X-Organization-Slug": ORG_SLUG,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch (_) {
    body = text;
  }
  if (!res.ok) {
    const err = new Error(`Sokosumi ${res.status}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

async function getColumnIds(apiKey) {
  if (columnIds) return columnIds;
  const table = (await soko(`/drive/tables/${TABLE_ID}`, apiKey))?.data || {};
  const ids = {};
  for (const c of table.columns || []) ids[c.name] = c.id;
  if (!ids.Email) throw new Error('Waitlist table has no "Email" column');
  columnIds = ids;
  return ids;
}

// Website is optional. Accept it with or without a scheme (add https:// when
// missing), reject control chars/credentials/non-HTTP(S), and return canonical URL.
function normalizeWebsite(website) {
  if (!website) return "";
  if (website.length > 2048 || CTRL_RE.test(website)) return null;
  const candidate = /^https?:\/\//i.test(website)
    ? website
    : "https://" + website.replace(/^\/+/, "");
  let parsed = null;
  try {
    parsed = new URL(candidate);
  } catch (_) {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return DOMAIN_RE.test(parsed.hostname) ? parsed.href : null;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  let email = "";
  let website = "";
  try {
    const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : req.body;
    const data =
      typeof raw === "string"
        ? JSON.parse(raw || "{}")
        : raw && typeof raw === "object"
          ? raw
          : {};
    email = typeof data.email === "string" ? data.email.trim() : "";
    website = typeof data.website === "string" ? data.website.trim() : "";
  } catch (_) {}

  if (!email || email.length > 320 || CTRL_RE.test(email) || !EMAIL_RE.test(email)) {
    res.status(400).json({ error: "Please enter a valid email." });
    return;
  }
  website = normalizeWebsite(website);
  if (website === null) {
    res.status(400).json({ error: "Please enter a valid website, or leave it blank." });
    return;
  }

  const apiKey = (process.env.SOKOSUMI_API_KEY || "").trim();
  if (!apiKey) {
    console.error("waitlist: SOKOSUMI_API_KEY is not set; signup not saved");
    res.status(503).json({ error: "Signups are paused for a moment. Please try again soon." });
    return;
  }

  try {
    const cols = await getColumnIds(apiKey);
    const values = { [cols.Email]: email };
    if (cols.URL && website) values[cols.URL] = website;
    await soko(`/drive/tables/${TABLE_ID}/rows`, apiKey, {
      method: "POST",
      body: JSON.stringify({
        key: `signup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        insert: [{ values }],
      }),
    });
    res.status(200).json({ ok: true });
  } catch (e) {
    columnIds = null; // re-read the columns next time in case the table changed
    let rawDetail = "";
    try {
      rawDetail = e.body ? JSON.stringify(e.body) : String(e.message || "");
    } catch (_) {
      rawDetail = String(e.message || "error");
    }
    const detail = rawDetail.length > 240 ? `${rawDetail.slice(0, 237)}...` : rawDetail;
    console.error("waitlist save failed:", e.status || e.name || "error", detail);
    res.status(502).json({ error: "Could not save your signup. Please try again." });
  }
};
