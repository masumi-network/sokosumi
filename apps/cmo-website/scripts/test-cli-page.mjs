import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { test } from "vitest";
import cliSource from "../public/cli.js?raw";

function makeEl(tag, initial = {}) {
  const attrs = new Map();
  const classes = new Set();
  const handlers = new Map();
  return {
    tagName: tag.toUpperCase(),
    className: "",
    dataset: { ...(initial.dataset || {}) },
    textContent: initial.textContent || "",
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      contains: (name) => classes.has(name),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    addEventListener: (name, fn) => handlers.set(name, fn),
    click: () => handlers.get("click")?.(),
    keydown: (key) => handlers.get("keydown")?.({ key, preventDefault() {} }),
    focus() {
      this.focused = true;
    },
    querySelector: (sel) => (sel === "[data-copy-label]" ? initial.copyLabel || null : null),
    append(...nodes) {
      for (const node of nodes) {
        this.textContent +=
          typeof node === "string" ? node : node.textContent || "";
      }
    },
  };
}

test("cli.js switches install methods, terminal scenes, MCP snippets, and copies commands", async () => {
  const installTabs = ["npx", "npm", "pnpm", "mcp"].map((k) =>
    makeEl("button", { dataset: { installTab: k } }),
  );
  const installCode = makeEl("span");
  const installMeta = makeEl("span");
  const installCopyLabel = makeEl("span", { textContent: "Copy" });
  const installCopyBtn = makeEl("button", { copyLabel: installCopyLabel });

  const termTabs = ["release", "trends", "seo", "json"].map((k) =>
    makeEl("button", { dataset: { termTab: k } }),
  );
  const termTitle = makeEl("span");
  const termBrand = makeEl("span");
  const termConn = makeEl("span");
  const termLines = makeEl("pre");
  const termPrompt = makeEl("span");
  const termCopyLabel = makeEl("span", { textContent: "Copy" });
  const termCopyBtn = makeEl("button", { copyLabel: termCopyLabel });

  const mcpTabs = ["claude", "json", "curl"].map((k) =>
    makeEl("button", { dataset: { mcpTab: k } }),
  );
  const mcpPre = makeEl("pre");
  const mcpCopyLabel = makeEl("span", { textContent: "Copy" });
  const mcpCopyBtn = makeEl("button", { copyLabel: mcpCopyLabel });

  const copied = [];
  let blockClipboard = false;
  const document = {
    createElement: (tag) => makeEl(tag),
    querySelectorAll: (sel) => {
      if (sel === "[data-install-tab]") return installTabs;
      if (sel === "[data-term-tab]") return termTabs;
      if (sel === "[data-mcp-tab]") return mcpTabs;
      return [];
    },
    querySelector: (sel) => {
      switch (sel) {
        case "[data-install-code]":
          return installCode;
        case "[data-install-meta]":
          return installMeta;
        case "[data-install-copy]":
          return installCopyBtn;
        case "[data-term-title]":
          return termTitle;
        case "[data-term-brand]":
          return termBrand;
        case "[data-term-conn]":
          return termConn;
        case "[data-term-lines]":
          return termLines;
        case "[data-term-prompt]":
          return termPrompt;
        case "[data-term-copy]":
          return termCopyBtn;
        case "[data-mcp-pre]":
          return mcpPre;
        case "[data-mcp-copy]":
          return mcpCopyBtn;
        default:
          return null;
      }
    },
  };

  vm.runInNewContext(cliSource, {
    window: { setTimeout: () => 0 },
    document,
    navigator: {
      clipboard: {
        writeText: async (text) => {
          if (blockClipboard) throw new Error("Permission denied");
          copied.push(text);
        },
      },
    },
  });

  // Initial state
  assert.equal(installCode.textContent, "npx @cmo-xyz/cli");
  assert.match(termLines.textContent, /release-v2\.4\.md/);
  assert.match(mcpPre.textContent, /https:\/\/mcp\.cmo\.xyz/);

  for (const tabs of [installTabs, termTabs, mcpTabs]) {
    const last = tabs.at(-1);
    tabs[0].keydown("ArrowLeft");
    assert.equal(last.focused, true);
    assert.equal(last.getAttribute("aria-selected"), "true");
    assert.equal(last.getAttribute("tabindex"), "0");
    assert.equal(tabs[0].getAttribute("tabindex"), "-1");
    last.keydown("ArrowRight");
    assert.equal(tabs[0].getAttribute("aria-selected"), "true");
    tabs[0].keydown("End");
    assert.equal(last.getAttribute("aria-selected"), "true");
    last.keydown("Home");
    assert.equal(tabs[0].getAttribute("aria-selected"), "true");
  }

  // Switch install tab to pnpm and copy
  installTabs[2].click();
  assert.equal(installCode.textContent, "pnpm add -g @cmo-xyz/cli && cmo");
  await installCopyBtn.click();
  assert.equal(installCopyLabel.textContent, "Copied");

  // Switch terminal scene to Trends & Strategy and verify live breakout adaptation
  termTabs[1].click();
  assert.match(termLines.textContent, /Trend Radar/);
  assert.equal(termBrand.textContent, "acme.com");

  // Switch terminal scene to json and copy
  termTabs[3].click();
  assert.match(termLines.textContent, /"awaitingApproval": 2/);
  await termCopyBtn.click();

  // Switch MCP tab to json and copy
  mcpTabs[1].click();
  assert.match(mcpPre.textContent, /"mcpServers"/);
  await mcpCopyBtn.click();

  assert.deepEqual(copied, [
    "pnpm add -g @cmo-xyz/cli && cmo",
    "cmo drafts --json",
    mcpPre.textContent,
  ]);

  installTabs[1].click();
  assert.equal(installCopyLabel.textContent, "Copy");
  const pending = installCopyBtn.click();
  installTabs[0].click();
  await pending;
  assert.equal(installCopyLabel.textContent, "Copy");
  assert.equal(installCopyBtn.classList.contains("is-copied"), false);

  blockClipboard = true;
  await termCopyBtn.click();
  assert.equal(termCopyLabel.textContent, "Blocked");
  assert.equal(termCopyBtn.classList.contains("is-copied"), false);
});

test("/cli page renders hero ASCII terminal, keeps only llms.txt sublink, and stays free of Sokosumi branding", () => {
  const html = fs.readFileSync(
    path.resolve(process.cwd(), "public/cli/index.html"),
    "utf8",
  );
  assert.equal(/sokosumi/i.test(html), false, "CLI page must never mention Sokosumi");
  assert.equal(/Every command, click to copy/i.test(html), false);
  assert.equal(/See plans/i.test(html), false);
  assert.equal(/CMO_TOKEN/i.test(html), false);
  assert.equal(/\/register|cmo register/i.test(html), false, "CLI showcase must focus on marketing workflows, not signup");
  assert.match(html, /Read llms\.txt/);
  assert.match(html, /cli-ascii-cmo/);
  assert.match(html, /rel="canonical" href="https:\/\/www\.cmo\.xyz\/cli"/);
  assert.match(html, /data-gtm="GTM-PH85H6XS"/);
  assert.match(html, /https:\/\/mcp\.cmo\.xyz/);
});
