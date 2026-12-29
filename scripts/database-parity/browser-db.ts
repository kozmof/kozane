import { onTestFinished } from "vitest";
import { createWasmDatabase } from "./adapter.js";
export * from "../../packages/kozane/src/test-utils/db-common.js";
const exports = new WeakMap<object, () => Promise<Uint8Array>>();
let template: Uint8Array | undefined;
export async function exportTestDB(db: object) {
  return exports.get(db)!();
}
export async function createTestDB() {
  const worker = new Worker(new URL("./api-worker.ts", import.meta.url), { type: "module" });
  let sequence = 0;
  const pending = new Map<
    number,
    { resolve(rows: unknown[][]): void; reject(error: Error): void }
  >();
  const fail = (error: Error) => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    worker.terminate();
  };
  worker.onerror = () => fail(new Error("Database parity worker failed"));
  worker.onmessageerror = () => fail(new Error("Database parity worker response failed"));
  worker.onmessage = ({ data }) => {
    const request = pending.get(data.id);
    if (!request) return;
    pending.delete(data.id);
    if (data.error) request.reject(new Error(data.error));
    else request.resolve(data.rows);
  };
  onTestFinished(() => fail(new Error("Database parity test finished")));
  function request<T>(message: object) {
    return new Promise<T>((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve: resolve as (rows: unknown[][]) => void, reject });
      worker.postMessage({ id, ...message });
    });
  }
  if (template) await request({ method: "restore", bytes: template });
  const db = await createWasmDatabase((sql, args = []) => request({ sql, args }));
  exports.set(db, () => request({ method: "export" }));
  template ??= await exportTestDB(db);
  return db;
}
