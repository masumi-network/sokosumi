import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// A relative import, not a workspace dependency: every file here ships, and
// the package.json must not name the platform's packages.
import { cmoJargonIn } from "../../packages/utils/src/cmo-plain-words.ts";

// The plugin's required fields, the directory's README and bin/ rules, and
// CMO.xyz's naming and voice rules, so CI catches a broken plugin without the
// Claude CLI. `claude plugin validate apps/cmo-plugin` still checks the full
// manifest schema.
const pluginDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(pluginDir, "../..");
const read = (path) => readFileSync(join(pluginDir, path), "utf8");
const readJson = (path) => JSON.parse(read(path));

const commandFiles = readdirSync(join(pluginDir, "commands")).map(
  (name) => `commands/${name}`,
);

/** Every file the plugin ships, as paths relative to the plugin folder. */
function pluginFiles(dir = pluginDir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    // Ignored by Git, so never shipped.
    if (entry.name === "node_modules" || entry.name === ".turbo") return [];
    const path = join(dir, entry.name);
    return entry.isDirectory()
      ? pluginFiles(path)
      : [relative(pluginDir, path)];
  });
}

/** The README's words outside code blocks, as the directory counts them. */
function proseWordCount(markdown) {
  return markdown
    .replace(/```[\s\S]*?```/g, "")
    .split(/\s+/)
    .filter((word) => /\w/.test(word)).length;
}

describe("CMO.xyz Claude plugin", () => {
  it("has the manifest the directory requires", () => {
    const manifest = readJson(".claude-plugin/plugin.json");

    // `name` is the install id: changing it breaks every install.
    expect(manifest.name).toBe("cmo");
    expect(manifest.displayName).toBe("CMO.xyz");
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.description.length).toBeGreaterThan(0);
    expect(manifest.author).toEqual({
      name: "Sumico, Inc.",
      url: "https://www.cmo.xyz",
    });
    expect(manifest.license).toBe("MIT");
    expect(manifest.privacyPolicyUrl).toBe("https://www.cmo.xyz/privacy");
    expect(readdirSync(join(pluginDir, ".claude-plugin"))).toEqual([
      "plugin.json",
    ]);
  });

  it("connects only to the CMO.xyz MCP server", () => {
    expect(readJson(".mcp.json")).toEqual({
      mcpServers: { cmo: { type: "http", url: "https://mcp.cmo.xyz" } },
    });
  });

  it("has a README of at least 40 words", () => {
    expect(proseWordCount(read("README.md"))).toBeGreaterThanOrEqual(40);
  });

  it("gives each command a description", () => {
    expect(commandFiles.sort()).toEqual([
      "commands/briefing.md",
      "commands/hire.md",
    ]);
    for (const file of commandFiles) {
      expect(read(file), file).toMatch(/^---\ndescription: \S.*\n---\n/);
    }
  });

  it("names only tools the CMO MCP server registers", () => {
    const serverDir = join(repoRoot, "apps/core/src/lib/cmo-mcp");
    const registered = new Set(
      readdirSync(serverDir)
        .filter((name) => name.endsWith(".ts") && !name.includes(".test."))
        .flatMap((name) =>
          [
            ...readFileSync(join(serverDir, name), "utf8").matchAll(
              /registerTool\(\s*"(cuso_\w+)"/g,
            ),
          ].map((match) => match[1]),
        ),
    );
    expect(registered.size).toBeGreaterThan(0);

    for (const file of [...commandFiles, "README.md"]) {
      for (const [, tool] of read(file).matchAll(/`(cuso_\w+)`/g)) {
        expect(registered, `${file} names ${tool}`).toContain(tool);
      }
    }
  });

  it("ships nothing the directory refuses or CMO.xyz must not say", () => {
    expect(existsSync(join(pluginDir, "bin"))).toBe(false);
    for (const file of pluginFiles()) {
      // CMO.xyz never names the platform it runs on.
      expect(read(file), file).not.toMatch(/soko\s*sumi/i);
    }
    for (const file of [...commandFiles, "README.md"]) {
      expect(cmoJargonIn(read(file)), file).toEqual([]);
    }
  });

  it("is listed in the repository's marketplace for testing over Git", () => {
    const marketplace = JSON.parse(
      readFileSync(join(repoRoot, ".claude-plugin/marketplace.json"), "utf8"),
    );
    expect(marketplace.plugins).toEqual([
      expect.objectContaining({ name: "cmo", source: "./apps/cmo-plugin" }),
    ]);
  });
});
