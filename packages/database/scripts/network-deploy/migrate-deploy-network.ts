import { runBootstrapDeploy } from "./bootstrap.js";
import { runGuardedDeploy } from "./rebind-preview.js";
import { runReconcile } from "./recovery.js";
import { registerMoveBaselines } from "./resolve-move.js";

const [command, ...args] = process.argv.slice(2);
if (command === "reconcile") process.exitCode = await runReconcile(args);
else if (command === "register-move" && !args.length)
  process.exitCode = await registerMoveBaselines({ dump: {} });
else if (command === "--bootstrap" && !args.length)
  process.exitCode = await runBootstrapDeploy();
else if (command !== undefined) {
  console.info("deployment command refused");
  process.exitCode = 2;
} else {
  // The build host injects PG* names that pg would read; the deploy uses only its explicit URLs.
  for (const key of Object.keys(process.env))
    if (key.startsWith("PG")) delete process.env[key];
  const stop = new AbortController();
  const handleSignal = () => {
    if (stop.signal.aborted) process.exit(1);
    stop.abort();
  };
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, handleSignal);
  try {
    process.exitCode = await runGuardedDeploy({ signal: stop.signal });
  } finally {
    for (const signal of ["SIGTERM", "SIGINT"] as const)
      process.off(signal, handleSignal);
  }
}
