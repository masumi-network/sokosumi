#!/usr/bin/env node
import { runCmoCli } from "../src/cli/run.js";

const code = await runCmoCli({ argv: process.argv.slice(2) });
process.exit(code);
