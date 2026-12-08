import { runDeploySupervisor } from "./supervisor.js";

if (process.argv.length > 2) {
  console.info("deployment command refused");
  process.exitCode = 2;
} else process.exitCode = await runDeploySupervisor();
