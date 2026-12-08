import { runBootstrapDeploy } from "./bootstrap.js";
import { runDeploySupervisor } from "./supervisor.js";

const args = process.argv.slice(2);
if (!args.length) process.exitCode = await runDeploySupervisor();
else if (args.length === 1 && args[0] === "--bootstrap")
  process.exitCode = await runBootstrapDeploy();
else {
  console.info("deployment command refused");
  process.exitCode = 2;
}
