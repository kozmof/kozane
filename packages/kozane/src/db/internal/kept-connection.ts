import { LibsqlError, type Client, type InStatement, type ResultSet } from "@libsql/client";

export interface ConnectionSource {
  /** Open a configured connection to the current database file. */
  open(): Promise<Client>;
  /** Identify the current database file, or return null when it cannot be read. */
  file(): string | null;
}
export interface KeptTransaction {
  /** Stable while transactions share the connection. A replacement has another identity. */
  readonly connection: object;
  execute(statement: InStatement): Promise<ResultSet>;
  batch(statements: InStatement[]): Promise<ResultSet[]>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  /** Return the connection. Call this once, after commit or rollback. */
  close(): void;
}
const endsTransaction = /^\s*(?:COMMIT|END|ROLLBACK)\b/i;

/**
 * Keep one connection and lend it to one whole transaction at a time. A libsql client gives its
 * connection to each `transaction()` and opens another afterwards, and every new connection
 * parses the complete schema again.
 */
export class KeptConnection {
  #client: Client | null = null;
  #file: string | null = null;
  #busy = false;
  #closed = false;
  readonly #source: ConnectionSource;

  constructor(source: ConnectionSource) {
    this.#source = source;
  }

  /** False while another transaction holds the connection, and after close. */
  get available(): boolean {
    return !this.#busy && !this.#closed;
  }

  async begin(statement: "BEGIN IMMEDIATE" | "BEGIN DEFERRED"): Promise<KeptTransaction> {
    if (!this.available) throw new Error("The database connection is not available");
    this.#busy = true;
    try {
      // A connection stays with the file it opened, even after another file takes its path.
      const file = this.#source.file();
      if (this.#client && (file === null || file !== this.#file)) this.#discard();
      this.#client ??= await this.#source.open();
      this.#file = file;
      await this.#client.execute(statement);
      return this.#transaction(this.#client);
    } catch (cause) {
      // A failed prepared BEGIN can leave a busy statement on this connection.
      this.#release(true);
      throw cause;
    }
  }

  #transaction(client: Client): KeptTransaction {
    let open = true;
    let failed = false;
    let last: Promise<unknown> = Promise.resolve();
    // SQLite can end a transaction itself, for example after a full disk. A plain statement
    // would then commit on its own. BEGIN succeeds only when no transaction is active.
    const observe = async () => {
      try {
        await client.execute("BEGIN");
      } catch {
        return;
      }
      open = false;
      await client.execute("ROLLBACK");
    };
    const inOrder = <T>(operation: () => Promise<T>): Promise<T> => {
      const result = last.then(operation);
      last = result.catch(() => {});
      return result;
    };
    const execute = (statement: InStatement) =>
      inOrder(async () => {
        if (!open) throw new LibsqlError("The transaction is closed", "TRANSACTION_CLOSED");
        try {
          const result = await client.execute(statement);
          if (endsTransaction.test(typeof statement === "string" ? statement : statement.sql))
            await observe();
          return result;
        } catch (cause) {
          failed = true;
          await observe();
          throw cause;
        }
      });
    return {
      connection: client,
      execute,
      // A client batch owns a transaction. These statements already have one.
      batch: async (statements) => {
        const results = [];
        for (const statement of statements) results.push(await execute(statement));
        return results;
      },
      commit: () =>
        inOrder(async () => {
          if (!open) throw new LibsqlError("The transaction is closed", "TRANSACTION_CLOSED");
          try {
            // A prepared COMMIT keeps its lock after a deferred constraint failure. This path
            // releases the failed statement and rolls back.
            await client.executeMultiple("COMMIT");
            open = false;
          } catch (cause) {
            failed = true;
            await observe();
            throw cause;
          }
        }),
      rollback: () =>
        inOrder(async () => {
          failed = true;
          if (!open) return;
          await client.execute("ROLLBACK");
          open = false;
        }),
      close: () => this.#release(failed || open),
    };
  }

  #release(replace: boolean): void {
    this.#busy = false;
    if (replace || this.#closed) this.#discard();
  }
  #discard(): void {
    const client = this.#client;
    this.#client = null;
    client?.close();
  }

  /** Close now, or when the current transaction ends. */
  close(): void {
    this.#closed = true;
    if (!this.#busy) this.#discard();
  }
}
