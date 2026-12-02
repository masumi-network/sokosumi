import { Client } from "pg";
import { vi } from "vitest";

/** Every statement the pool's connections send: SQL text and bindings. */
function recordSql() {
  const statements: { text: string; values: unknown[] }[] = [];
  const query = Client.prototype.query;
  const spy = vi.spyOn(Client.prototype, "query").mockImplementation(function (
    this: Client,
    ...args: unknown[]
  ) {
    const [first, second] = args as [unknown, unknown];
    const config =
      typeof first === "object" && first !== null
        ? (first as { text?: string; values?: unknown[] })
        : { text: first as string, values: second as unknown[] | undefined };
    statements.push({
      text: String(config.text),
      values: Array.isArray(config.values) ? config.values : [],
    });
    return (query as (...a: unknown[]) => unknown).apply(this, args);
  } as never);
  return { statements, restore: () => spy.mockRestore() };
}

export async function recorded(run: () => Promise<unknown>) {
  const recording = recordSql();
  let error: unknown;
  try {
    await run();
  } catch (caught) {
    error = caught;
  } finally {
    recording.restore();
  }
  return { statements: recording.statements, error };
}
