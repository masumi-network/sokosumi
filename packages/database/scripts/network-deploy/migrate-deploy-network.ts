import { runBootstrapDeploy } from "./bootstrap.js";
import { runReconcile } from "./recovery.js";
import { registerMoveBaselines } from "./resolve-move.js";
import { runDeploySupervisor } from "./supervisor.js";

const [command, ...args] = process.argv.slice(2);
if (command === "reconcile") process.exitCode = await runReconcile(args);
else if (command === "register-move" && !args.length)
  process.exitCode = await registerMoveBaselines({ dump: {} });
else if (command === "--bootstrap" && !args.length)
  process.exitCode = await runBootstrapDeploy();
else if (command !== undefined) {
  console.info("deployment command refused");
  process.exitCode = 2;
} else process.exitCode = await runDeploySupervisor();
