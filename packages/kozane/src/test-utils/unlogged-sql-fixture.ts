/** Deliberate corruption for read-only diagnostics. Production connections never use this helper. */
import type { Client } from "@libsql/client";

export async function unloggedFixtureSql(client: Client, operation: () => Promise<void>) {
  const guards = await client.execute(
    "SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND (name GLOB 'action_workspace_guard_*' OR name GLOB 'recovery_write_block_*') ORDER BY name",
  );
  const removed: string[] = [];
  try {
    for (const row of guards.rows) {
      await client.execute(`DROP TRIGGER "${String(row.name).replaceAll('"', '""')}"`);
      removed.push(String(row.sql));
    }
    await operation();
  } finally {
    for (const definition of removed) await client.execute(definition);
  }
}
