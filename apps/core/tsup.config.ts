import { defineConfig } from "tsup";

const target = process.env.CORE_BUILD_TARGET;
const outDir = target === "sync" ? "dist-sync" : "dist";

export default defineConfig([
  {
    entry: {
      [target === "sync" ? "sync" : "index"]: `src/${target ?? "index"}.ts`,
    },
    format: ["esm"],
    target: "node26",
    outDir,
    // Both builds share an output directory. The build script clears it once
    // up front so neither can delete the other's output.
    clean: false,
    sourcemap: true,
    minifyWhitespace: true,
    minifySyntax: true,
    keepNames: true,
    dts: false,
    // `@sokosumi/database` ships TypeScript source (ADR 0035), so it must be
    // compiled into the bundle. Its Prisma drivers stay external: `pg` is
    // CommonJS and dies at import when inlined, and keeping `@prisma/client`
    // external stops the wasm query compiler being embedded as base64.
    // `@sokosumi/mcp-ui` is the MCP views as HTML strings (ADR 0083): bundled,
    // so the function needs no file from the package at runtime.
    // Bundle Soko Bot so the API only loads the exports its handlers need.
    noExternal: [
      "@sokosumi/database",
      "@sokosumi/mcp-ui",
      "@sokosumi/soko-bot",
    ],
    external: ["pg", "@prisma/client", "@prisma/adapter-pg"],
    // `@hono/zod-openapi` adds `.openapi()` only to zod schemas built after it
    // loads. Code splitting can hoist a chunk that loads `@sokosumi/soko-bot`
    // first, leaving its schemas without `.openapi()` and crashing Core at boot.
    banner: { js: 'import "@hono/zod-openapi";' },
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
    outDir,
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
