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

  const termTabs = ["chat", "seo", "json", "council"].map((k) =>
    makeEl("button", { dataset: { termTab: k } }),
  );
  const termTitle = makeEl("span");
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

  const cmdCopyLabel = makeEl("span", { textContent: "Copy" });
  const cmdRow = makeEl("button", {
    dataset: { copyCmd: "cmo seo" },
    copyLabel: cmdCopyLabel,
  });

  const copied = [];
  const document = {
    createElement: (tag) => makeEl(tag),
    querySelectorAll: (sel) => {
      if (sel === "[data-install-tab]") return installTabs;
      if (sel === "[data-term-tab]") return termTabs;
      if (sel === "[data-mcp-tab]") return mcpTabs;
      if (sel === "[data-copy-cmd]") return [cmdRow];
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
          copied.push(text);
        },
      },
    },
  });

  // Initial state
  assert.equal(installCode.textContent, "npx @cmo-xyz/cli");
  assert.match(termLines.textContent, /CHANGELOG\.md/);
  assert.match(mcpPre.textContent, /https:\/\/mcp\.cmo\.xyz/);

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  // Switch install tab to pnpm and copy
  installTabs[2].click();
  assert.equal(installCode.textContent, "pnpm add -g @cmo-xyz/cli && cmo");
  installCopyBtn.click();
  await flush();
  assert.equal(installCopyLabel.textContent, "Copied");

  // Switch terminal scene to json
  termTabs[2].click();
  assert.match(termLines.textContent, /"awaitingApproval": 2/);
  termCopyBtn.click();
  await flush();

  // Switch MCP tab to json and copy
  mcpTabs[1].click();
  assert.match(mcpPre.textContent, /"mcpServers"/);
  mcpCopyBtn.click();
  await flush();

  // Click-to-copy command row
  cmdRow.click();
  await flush();
  assert.equal(cmdCopyLabel.textContent, "Copied");
  assert.deepEqual(copied, [
    "pnpm add -g @cmo-xyz/cli && cmo",
    "cmo status calendar --json",
    mcpPre.textContent,
    "cmo seo",
  ]);
});

test("/cli page stays free of Sokosumi branding and wires GTM + canonical URL", () => {
  const html = fs.readFileSync(
    path.resolve(process.cwd(), "public/cli/index.html"),
    "utf8",
  );
  assert.equal(/sokosumi/i.test(html), false, "CLI page must never mention Sokosumi");
  assert.match(html, /rel="canonical" href="https:\/\/www\.cmo\.xyz\/cli"/);
  assert.match(html, /data-gtm="GTM-PH85H6XS"/);
  assert.match(html, /https:\/\/mcp\.cmo\.xyz/);
});
