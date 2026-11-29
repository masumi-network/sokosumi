import { readFile } from "node:fs/promises";
import path from "node:path";
import { defineConfig, type Options } from "tsup";

type EsbuildPlugin = NonNullable<Options["esbuildPlugins"]>[number];

/**
 * `import text from "./file.js?raw"` as a string, as Vite (and so Vitest)
 * reads it: the vendored UI shots kit is loaded into a page, not run here.
 */
const rawText: EsbuildPlugin = {
  name: "raw-text",
  setup(build) {
    build.onResolve({ filter: /\?raw$/ }, (args) => ({
      path: path.resolve(args.resolveDir, args.path.slice(0, -"?raw".length)),
      namespace: "raw-text",
    }));
    build.onLoad({ filter: /.*/, namespace: "raw-text" }, async (args) => ({
      contents: await readFile(args.path, "utf8"),
      loader: "text",
    }));
  },
};

export default defineConfig([
  {
    entry: ["src/index.ts"],
    format: ["esm"],
    target: "node26",
    outDir: "dist",
    // Both builds share `dist`; the build script clears it once up front so
    // neither can delete the other's output.
    clean: false,
    sourcemap: true,
    dts: false,
    // `@sokosumi/database` ships TypeScript source (ADR 0035), so it must be
    // compiled into the bundle. Its Prisma drivers stay external: `pg` is
    // CommonJS and dies at import when inlined, and keeping `@prisma/client`
    // external stops the wasm query compiler being embedded as base64.
    // `@sokosumi/mcp-ui` is the MCP views as HTML strings (ADR 0083): bundled,
    // so the function needs no file from the package at runtime.
    noExternal: ["@sokosumi/database", "@sokosumi/mcp-ui"],
    external: ["pg", "@prisma/client", "@prisma/adapter-pg"],
    // `@hono/zod-openapi` adds `.openapi()` only to zod schemas built after it
    // loads. Code splitting can hoist a chunk that loads `@sokosumi/soko-bot`
    // first, leaving its schemas without `.openapi()` and crashing Core at boot.
    banner: { js: 'import "@hono/zod-openapi";' },
    esbuildPlugins: [rawText],
    esbuildOptions(options) {
      options.alias = {
        "@": "./src",
      };
    },
  },
  {
    // The Soko Bot runner is copied into each bot's sandbox and run with plain
    // `node`, so it carries every dependency in one file.
    entry: { "soko-bot-runner": "src/soko-bot-runner/index.ts" },
    format: ["esm"],
    // vercel/sandbox/universal still runs Node 24, so this bundle stays on that target.
    target: "node24",
    platform: "node",
    outDir: "dist",
    outExtension: () => ({ js: ".mjs" }),
    clean: false,
    sourcemap: false,
    dts: false,
    splitting: false,
    noExternal: [/.*/],
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
  },
]);
