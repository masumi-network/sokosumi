import { runDeploySupervisor } from "./supervisor.js";

process.exitCode = await runDeploySupervisor();
