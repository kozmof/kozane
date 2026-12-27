import { afterEach, beforeEach, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { brandDb, migrateNodeDatabase } from "../../db/tx.js";
import * as schema from "../../db/schema.js";
import { createNamespace } from "../../db/api/namespace.js";
import {
  localTableNames,
  recoveryDestinationTableNames,
} from "../../../../core/src/actions/local-tables.js";

const worker = resolve("packages/kozane/src/test-utils/image-crash-worker.ts");
const loader = createRequire(join(process.cwd(), "package.json")).resolve("tsx");
const bytes = '<svg xmlns="http://www.w3.org/2000/svg"/>';
let root: string;
let client: Client;
const images = () => join(root, ".kozane", "assets", "images");
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "kozane-image-crash-"));
  client = createClient({ url: `file:${join(root, "db.sqlite")}` });
  const db = brandDb(drizzle(client, { schema }));
  await migrateNodeDatabase(db, { migrationsFolder: resolve("drizzle") });
  await createNamespace({ db, name: "Crash recovery" });
  client.close();
});
afterEach(async () => {
  client.close();
  await fs.rm(root, { recursive: true, force: true });
});

/** Kill only after the worker acknowledges the precise boundary. Never use timing sleeps. */
async function run(operation: string, stop = "", atBoundary?: () => Promise<void>) {
  await new Promise<void>((resolveRun, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--max-old-space-size=384",
        "--expose-gc",
        "--import",
        loader,
        worker,
        root,
        operation,
        stop,
      ],
      {
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: { ...process.env, KOZANE_MEMORY_MODE: "0" },
      },
    );
    let output = "";
    let reached = false;
    let complete = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Timed out during ${operation} at ${stop}\n${output}`));
    }, 15000);
    child.stdout!.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr!.on("data", (chunk) => {
      output += chunk;
    });
    child.on("message", (message: { boundary?: string; complete?: boolean }) => {
      if (stop && message.boundary === stop) {
        reached = true;
        Promise.resolve()
          .then(atBoundary)
          .then(
            () => child.kill("SIGKILL"),
            (error) => {
              child.kill("SIGKILL");
              reject(error);
            },
          );
      }
      if (message.complete) complete = true;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (stop ? reached && signal === "SIGKILL" : complete && code === 0) resolveRun();
      else
        reject(new Error(`Unexpected ${operation} exit ${code}/${signal} at ${stop}\n${output}`));
    });
  });
}
async function snapshot() {
  // Every observation opens a new connection to the committed state.
  client = createClient({ url: `file:${join(root, "db.sqlite")}` });
  try {
    const uploads = (
      await client.execute("SELECT * FROM local_image_upload ORDER BY filename")
    ).rows.map((row) => ({ ...row }));
    const cards = (await client.execute("SELECT id,content FROM card ORDER BY id")).rows.map(
      (row) => ({ ...row }),
    );
    expect((await client.execute("PRAGMA integrity_check")).rows[0].integrity_check).toBe("ok");
    expect((await client.execute("PRAGMA foreign_key_check")).rows).toEqual([]);
    return { uploads, cards };
  } finally {
    client.close();
  }
}
async function contents(path: string) {
  return fs.readFile(path, "utf8").catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

async function identity(path: string) {
  const stat = await fs.lstat(path, { bigint: true });
  return [stat.dev, stat.ino, stat.mtimeNs];
}

async function capturedState() {
  client = createClient({ url: `file:${join(root, "db.sqlite")}` });
  try {
    const rows = async (table: string) =>
      (await client.execute(`SELECT * FROM ${table} ORDER BY 1,2`)).rows.map((row) => ({ ...row }));
    return {
      owners: await rows("local_asset_manifest"),
      runs: await rows("action_effect_set"),
      originals: await rows("action"),
      buffers: await rows("kozane_action_capture_context"),
      effectsBuffer: await rows("kozane_action_capture_effect"),
      executions: await rows("action_execution"),
      effects: await rows("action_effect"),
      selection: await rows("action_workspace_selection"),
      context: await rows("action_context"),
      baseline: await rows("action_workspace_baseline"),
      epoch: await rows("action_workspace_enrollment"),
    };
  } finally {
    client.close();
  }
}

async function initializationState() {
  const connection = createClient({ url: `file:${join(root, "db.sqlite")}`, intMode: "bigint" });
  try {
    const definitions = (
      await connection.execute(
        "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name",
      )
    ).rows.map((row) => ({ ...row }));
    const tables: Record<string, Record<string, unknown>[]> = {};
    for (const definition of definitions.filter((row) => row.type === "table")) {
      const name = String(definition.name).replaceAll('"', '""');
      const result = await connection.execute(`SELECT * FROM "${name}" ORDER BY 1`);
      tables[String(definition.name)] = result.rows.map((row) => ({ ...row }));
    }
    expect((await connection.execute("PRAGMA integrity_check")).rows[0].integrity_check).toBe("ok");
    expect((await connection.execute("PRAGMA foreign_key_check")).rows).toEqual([]);
    return { definitions, tables };
  } finally {
    connection.close();
  }
}

it.each([
  "repair-entered",
  "repair-body-complete",
  "repair-image-owned",
  "repair-capture-complete",
  "repair-before-commit",
  "repair-committed",
])(
  "recovers requested inventory repair after process death at %s",
  async (stop) => {
    await run("repair-setup");
    const before = await initializationState();
    const filename = "00000000-0000-4000-8000-000000000001.svg";
    const path = join(images(), filename);
    const bytes = await contents(path),
      fileIdentity = await identity(path);
    const queue = join(images(), ".pending-delete", filename);
    await fs.mkdir(join(images(), ".pending-delete"), { recursive: true });
    await fs.writeFile(queue, "");
    const committed = stop === "repair-committed";
    let visible: Awaited<ReturnType<typeof initializationState>> | undefined;
    await run("repair-run", stop, async () => {
      visible = await initializationState();
      if (!committed) await run("contending-cleanup");
    });
    const after = await initializationState();
    expect(after).toEqual(visible);
    if (!committed) expect(after).toEqual(before);
    await run("repair-verify");
    if (!committed) {
      await run("maintenance");
      expect(await initializationState()).toEqual(before);
      await run("repair-run");
    }
    await run("repair-verify");
    const finished = await initializationState();
    expect(finished.definitions).toEqual(before.definitions);
    for (const table of [...localTableNames, ...recoveryDestinationTableNames]) {
      if (
        ![
          "local_asset_manifest",
          "action_workspace_selection",
          "action_workspace_run_context",
        ].includes(table)
      )
        expect(finished.tables[table]).toEqual(before.tables[table]);
    }
    expect(finished.tables.taskspace_local[0].last_seen_at).toBe(9007199254740993n);
    expect(
      finished.tables.card.find((row) => row.id === "repair-b")!.inventory_slot,
    ).toBeGreaterThan(6n);
    for (const card of finished.tables.card) {
      expect(card.created_at).toBe(9007199254740993n);
      expect(card.updated_at).toBe(9223372036854775807n);
    }
    expect(finished.tables.action_effect_set).toHaveLength(1);
    expect(finished.tables.action_effect_set[0]).toMatchObject({
      id: "repair-crash-effect",
      root_id: "repair-crash-root",
      complete: 1n,
    });
    expect(finished.tables.action.find((row) => row.id === "repair-crash-root")).toMatchObject({
      contract_ver: 1n,
      generated: "{}",
    });
    expect(finished.tables.action_execution).toHaveLength(1);
    expect(finished.tables.action_execution[0]).toMatchObject({
      action_id: "repair-crash-root",
      kind: "system.repair",
      parent_id: null,
      execution_ord: 0n,
    });
    expect(finished.tables.action_effect.length).toBeGreaterThan(0);
    expect(
      finished.tables.action_effect.every((row) => row.action_id === "repair-crash-root"),
    ).toBe(true);
    expect(finished.tables.action_workspace_selection).toHaveLength(1);
    expect(finished.tables.action_context[0]).toMatchObject({
      root_id: null,
      effect_set_id: null,
      action_id: null,
      next_ord: 0n,
      next_execution_ord: 0n,
    });
    const owners = finished.tables.local_asset_manifest;
    expect(owners.filter((row) => row.owner_kind !== "effect-set")).toEqual(
      before.tables.local_asset_manifest,
    );
    const effects = owners.filter((row) => row.owner_kind === "effect-set");
    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({ owner_id: "repair-crash-effect", state: "retained" });
    expect(JSON.parse(String(effects[0].manifest)).entries).toMatchObject([
      { name: ".kozane/assets/images/" + filename, byteLength: 6 },
    ]);
    await run("repair-retry-committed");
    await run("maintenance");
    expect(await initializationState()).toEqual(finished);
    expect(await contents(path)).toBe(bytes);
    expect(await identity(path)).toEqual(fileIdentity);
    expect(await contents(queue)).toBe("");
  },
  60000,
);

it.each([
  ["import-stage", "import-stage-1-before-commit"],
  ["import-stage", "import-stage-1-committed"],
  ["import-stage", "import-stage-2-before-commit"],
  ["import-stage", "import-stage-2-committed"],
  ["import-execute", "import-root-entered"],
  ["import-execute", "import-child-complete"],
  ["import-execute", "import-repair-complete"],
  ["import-execute", "import-image-handoff"],
  ["import-execute", "import-capture-complete"],
  ["import-execute", "import-execute-1-before-commit"],
  ["import-execute", "import-execute-1-committed"],
])(
  "recovers staged JSON import after process death during %s at %s",
  async (operation, stop) => {
    await run("import-setup");
    const initial = await initializationState();
    if (operation === "import-execute") await run("import-stage");
    const before = await initializationState();
    const filenames = [
      "00000000-0000-4000-8000-000000000001.svg",
      "00000000-0000-4000-8000-000000000002.svg",
    ];
    const files = await Promise.all(
      filenames.map(async (name) => ({
        path: join(images(), name),
        contents: await contents(join(images(), name)),
        identity: await identity(join(images(), name)),
      })),
    );
    const queue = join(images(), ".pending-delete");
    await fs.mkdir(queue, { recursive: true });
    for (const filename of filenames) await fs.writeFile(join(queue, filename), "");
    const committed = stop === "import-execute-1-committed";
    let visible: Awaited<ReturnType<typeof initializationState>> | undefined;
    await run(operation, stop, async () => {
      visible = await initializationState();
      const transactionActive = !stop.endsWith("committed");
      if (transactionActive) await run("contending-cleanup");
    });
    const after = await initializationState();
    expect(after).toEqual(visible);
    expect(after.definitions).toEqual(initial.definitions);
    expect(after.tables.taskspace_local).toEqual(initial.tables.taskspace_local);
    expect(after.tables.taskspace_local[0].last_seen_at).toBe(9007199254740993n);
    if (operation === "import-execute" && !committed) expect(after).toEqual(before);
    if (stop === "import-stage-1-before-commit") expect(after).toEqual(before);
    if (operation === "import-stage") {
      expect(after.tables.action_effect_set).toEqual([]);
      const stage = after.tables.local_asset_manifest.find(
        (owner) => owner.owner_kind === "pending-work",
      );
      expect(stage?.state).toBe(
        stop === "import-stage-1-before-commit"
          ? undefined
          : stop === "import-stage-2-committed"
            ? "retained"
            : "pending",
      );
      if (stage) {
        await run("maintenance");
        expect(await initializationState()).toEqual(after);
      }
      await run("import-stage");
    }
    if (!committed) {
      const retained = await initializationState();
      expect(
        retained.tables.local_asset_manifest.find((owner) => owner.owner_kind === "pending-work")
          ?.state,
      ).toBe("retained");
      await run("maintenance");
      expect(await initializationState()).toEqual(retained);
      await run("import-verify");
      await run("import-execute");
    }
    await run("import-verify");
    const finished = await initializationState();
    expect(finished.tables.action_effect_set).toHaveLength(1);
    expect(finished.tables.action_execution.map((entry) => entry.kind)).toEqual([
      "system.compose",
      "system.import",
      "system.repair",
    ]);
    expect(finished.tables.action_workspace_selection).toHaveLength(1);
    expect(finished.tables.action_context[0]).toMatchObject({
      root_id: null,
      effect_set_id: null,
      action_id: null,
    });
    expect(finished.tables.card).toHaveLength(2);
    expect(finished.tables.card.map((row) => row.created_at)).toEqual([123n, 123n]);
    expect(
      finished.tables.card.find((row) => row.id === "import-c2")!.inventory_slot,
    ).toBeGreaterThan(6n);
    expect(
      finished.tables.local_asset_manifest.filter((owner) => owner.owner_kind === "effect-set"),
    ).toHaveLength(1);
    expect(
      finished.tables.local_asset_manifest.find((owner) => owner.owner_kind === "pending-work")
        ?.state,
    ).toBe("released");
    const effect = finished.tables.local_asset_manifest.find(
      (owner) => owner.owner_kind === "effect-set",
    )!;
    expect(effect.state).toBe("retained");
    expect(
      JSON.parse(String(effect.manifest)).entries.map((entry: { name: string }) => entry.name),
    ).toEqual(filenames.map((name) => ".kozane/assets/images/" + name));
    expect(finished.tables.taskspace_local).toEqual(initial.tables.taskspace_local);
    await run("import-retry-committed");
    await run("maintenance");
    expect(await initializationState()).toEqual(finished);
    for (const file of files) {
      expect(await contents(file.path)).toBe(file.contents);
      expect(await identity(file.path)).toEqual(file.identity);
    }
    for (const filename of filenames) expect(await contents(join(queue, filename))).toBe("");
  },
  60000,
);

it.each([
  ["initial-stage", "initial-stage-1-before-commit"],
  ["initial-stage", "initial-stage-1-committed"],
  ["initial-repair", "initial-repair-1-before-commit"],
  ["initial-repair", "initial-repair-1-committed"],
  ["initial-prepare", "initial-prepare-1-before-commit"],
  ["initial-prepare", "initial-prepare-1-committed"],
  ["initial-prepare", "initial-validation-read"],
  ["initial-prepare", "initial-prepare-2-before-commit"],
  ["initial-prepare", "initial-prepare-2-committed"],
  ["initial-activate", "initial-activate-1-before-commit"],
  ["initial-activate", "initial-activate-1-committed"],
])(
  "resumes initial capture after process death during %s at %s",
  async (operation, stop) => {
    await run("initial-setup");
    const filename = "00000000-0000-4000-8000-000000000001.svg";
    const path = join(images(), filename);
    const bytes = await contents(path);
    const fileIdentity = await identity(path);
    const initial = await initializationState();
    for (const phase of ["initial-stage", "initial-repair", "initial-prepare"]) {
      if (phase === operation) break;
      await run(phase);
    }
    const before = await initializationState();
    const queue = join(images(), ".pending-delete", filename);
    await fs.mkdir(join(images(), ".pending-delete"), { recursive: true });
    await fs.writeFile(queue, "");
    let visible: Awaited<ReturnType<typeof initializationState>> | undefined;
    await run(operation, stop, async () => {
      // Observe only committed state while the other process and transaction live.
      visible = await initializationState();
      if (stop.endsWith("before-commit")) await run("contending-cleanup");
    });
    const after = await initializationState();
    expect(after).toEqual(visible);
    expect(after.tables.taskspace_local).toEqual(initial.tables.taskspace_local);
    expect(after.tables.card[0].updated_at).toBe(9007199254740993n);
    const rolledBackWholeStep = stop.endsWith("1-before-commit");
    if (rolledBackWholeStep) expect(after).toEqual(before);
    if (stop === "initial-stage-1-before-commit") {
      expect(after.tables.action_workspace_enrollment).toEqual([]);
      expect(after.tables.local_asset_manifest).toEqual([]);
    } else {
      await run("initial-verify");
      const repaired =
        operation === "initial-prepare" ||
        operation === "initial-activate" ||
        stop === "initial-repair-1-committed";
      expect(after.tables.card[0].inventory_id).toBe(repaired ? null : "initial-inventory");
      expect(after.tables.action_workspace_transition[0].next_batch).toBe(repaired ? 1n : 0n);
      expect(after.tables.action_workspace_boundary).toEqual([]);
      expect(after.tables.action_effect_set).toEqual([]);
      expect(after.tables.action_execution).toEqual([]);
      expect(after.tables.action_effect).toEqual([]);
      const active = stop === "initial-activate-1-committed";
      if (active)
        expect(
          JSON.parse(String(after.tables.action_workspace_enrollment[0].descriptor)).epochId,
        ).toBe("crash-first-active");
      else expect(after.tables.action_workspace_enrollment).toEqual([]);
      const candidatePublished =
        active || operation === "initial-activate" || stop === "initial-prepare-2-committed";
      expect(after.tables.action_workspace_transition[0].candidate !== null).toBe(
        candidatePublished,
      );
      expect(after.tables.action_workspace_transition[0].state).toBe(
        active ? "completed" : candidatePublished ? "prepared" : "pending",
      );
      const baselineOwners = after.tables.local_asset_manifest.filter(
        (row) => row.owner_kind === "baseline",
      );
      const candidateReserved =
        candidatePublished || (operation === "initial-prepare" && !rolledBackWholeStep);
      expect(baselineOwners).toHaveLength(candidateReserved ? 2 : 1);
      if (candidateReserved)
        expect(baselineOwners.filter((owner) => owner.state === "retained")).toHaveLength(
          candidatePublished ? 1 : 0,
        );
      if (!active && before.tables.action_workspace_baseline)
        expect(after.tables.action_workspace_baseline).toEqual(
          before.tables.action_workspace_baseline,
        );
    }
    await run("maintenance");
    expect(await initializationState()).toEqual(after);
    expect(await contents(queue)).toBe("");
    expect(await contents(path)).toBe(bytes);
    expect(await identity(path)).toEqual(fileIdentity);

    // Resume using only the original identity and durable database/file evidence.
    await run("initial-stage");
    await run("initial-repair");
    if (stop !== "initial-activate-1-committed") await run("initial-prepare");
    await run("initial-activate");
    const completed = await initializationState();
    expect(completed.tables.action_workspace_transition[0]).toMatchObject({
      next_batch: 1n,
      state: "completed",
    });
    expect(completed.tables.card[0]).toMatchObject({
      inventory_id: null,
      inventory_slot: null,
      updated_at: 9007199254740993n,
    });
    expect(completed.tables.taskspace_local).toEqual(initial.tables.taskspace_local);
    expect(completed.tables.local_asset_manifest.map((row) => row.state).sort()).toEqual([
      "pending",
      "retained",
    ]);
    expect(completed.tables.action_workspace_baseline).toHaveLength(1);
    // Completed retries must not rerun repair, recapture the baseline or refresh pins.
    await run("initial-stage");
    await run("initial-repair");
    await run("initial-activate");
    await run("initial-verify");
    await run("maintenance");
    expect(await initializationState()).toEqual(completed);
    expect(await contents(queue)).toBe("");
    expect(await contents(path)).toBe(bytes);
    expect(await identity(path)).toEqual(fileIdentity);
  },
  60000,
);

it.each([
  "action-body-complete",
  "action-owner-retained",
  "action-staging-released",
  "action-before-commit",
  "action-committed",
])(
  "preserves captured image history after process death at %s",
  async (stop) => {
    await run("capture-setup");
    const initial = await snapshot();
    const initialHistory = await capturedState();
    expect(initial.uploads).toHaveLength(3);
    const files = new Map<string, string>();
    const identities = new Map<string, bigint[]>();
    const queue = join(images(), ".pending-delete");
    await fs.mkdir(queue, { recursive: true });
    for (const upload of initial.uploads) {
      const name = String(upload.filename);
      files.set(name, (await contents(join(images(), name)))!);
      identities.set(name, await identity(join(images(), name)));
      await fs.writeFile(join(queue, name), "");
    }
    await run(
      "capture-action",
      stop,
      stop === "action-committed" ? undefined : () => run("contending-cleanup"),
    );
    const before = await snapshot();
    const history = await capturedState();
    const committed = stop === "action-committed";
    expect(before.cards).toHaveLength(committed ? 0 : 1);
    expect(before.uploads.filter((row) => row.state === "completed")).toHaveLength(
      committed ? 2 : 1,
    );
    if (!committed) expect(history).toEqual(initialHistory);
    else {
      expect(
        before.uploads.every((row) => row.state === "completed" || row.state === "abandoned"),
      ).toBe(true);
      expect(history.runs).toHaveLength(1);
      expect(history.runs[0]).toMatchObject({ id: "crash-action", complete: 1 });
      expect(history.executions).toHaveLength(1);
      const original = history.originals.find((row) => row.id === history.runs[0].root_id)!;
      const invocation = { input: JSON.parse(String(original.input)) };
      expect(invocation.input.cardId).toBe(initial.cards[0].id);
      expect(JSON.parse(String(history.executions[0].input))).toEqual(invocation.input);
      expect(history.selection).toHaveLength(1);
      expect(history.effects.some((row) => row.tbl === "card" && row.op === "U")).toBe(true);
      expect(history.effects.some((row) => row.tbl === "card" && row.op === "D")).toBe(true);
      expect(history.owners.find((row) => row.owner_id === "crash-action-staging")).toMatchObject({
        state: "released",
      });
      const retained = history.owners.find((row) => row.owner_id === "crash-action")!;
      expect(retained.state).toBe("retained");
      const expected = [...files.keys()].map((name) => ".kozane/assets/images/" + name).sort();
      expect(
        JSON.parse(String(retained.manifest)).entries.map((entry: { name: string }) => entry.name),
      ).toEqual(expected);
      expect(history.buffers).toEqual([]);
      expect(history.effectsBuffer).toEqual([]);
    }
    await run("capture-verify");
    await run("maintenance");
    expect(await snapshot()).toEqual(before);
    expect(await capturedState()).toEqual(history);
    for (const [name, bytes] of files) {
      expect(await contents(join(images(), name))).toBe(bytes);
      expect(await identity(join(images(), name))).toEqual(identities.get(name));
      expect(await contents(join(queue, name))).toBe("");
    }
    if (!committed) {
      await run("capture-action");
      expect((await snapshot()).cards).toEqual([]);
      expect(
        (await capturedState()).owners.find((row) => row.owner_id === "crash-action-staging"),
      ).toMatchObject({ state: "released" });
      await run("capture-verify");
      await run("maintenance");
      for (const [name, bytes] of files) {
        expect(await contents(join(images(), name))).toBe(bytes);
        expect(await identity(join(images(), name))).toEqual(identities.get(name));
      }
    }
  },
  60000,
);

it.each([
  ["reservation-committed", "pending", false, false],
  ["before-file", "pending", false, false],
  ["temporary-created", "pending", false, true],
  ["temporary-written", "pending", false, true],
  ["temporary-synced", "pending", false, true],
  ["linked", "pending", true, true],
  ["temporary-unlinked", "pending", true, false],
  ...(process.platform === "win32" ? [] : [["images-synced", "pending", true, false] as const]),
  ["installed-committed", "installed", true, false],
] as const)(
  "preserves upload evidence after process death at %s",
  async (stop, state, published, temporary) => {
    await run("upload", stop);
    const before = await snapshot();
    expect(before.cards).toEqual([]);
    expect(before.uploads).toHaveLength(1);
    expect(before.uploads[0]).toMatchObject({ state, error: null, completed_at: null });
    const name = String(before.uploads[0].filename);
    const live = join(images(), name);
    const pending = join(images(), `.upload-${name}`);
    const temporaryBytes = stop === "temporary-created" ? "" : bytes;
    expect(await contents(live)).toBe(published ? bytes : null);
    expect(await contents(pending)).toBe(temporary ? temporaryBytes : null);
    if (stop === "reservation-committed")
      await expect(fs.lstat(join(root, ".kozane"))).rejects.toMatchObject({ code: "ENOENT" });
    const queue = join(images(), ".pending-delete");
    await fs.mkdir(queue, { recursive: true });
    await fs.writeFile(join(queue, name), "");
    await run("maintenance");
    expect(await snapshot()).toEqual(before);
    expect(await contents(live)).toBe(published ? bytes : null);
    expect(await contents(pending)).toBe(temporary ? temporaryBytes : null);
    expect(await contents(join(queue, name))).toBe("");
    if (published && !temporary) {
      await run("recover");
      const recovered = await snapshot();
      expect(recovered.uploads[0].state).toBe("installed");
      expect(await contents(live)).toBe(bytes);
      await run("card");
      expect((await snapshot()).uploads[0].state).toBe("completed");
    }
  },
  30000,
);

it.each(["card-before-commit", "card-committed"])(
  "preserves atomic card handoff after process death at %s",
  async (stop) => {
    await run("upload");
    await run("card", stop);
    const before = await snapshot();
    const committed = stop === "card-committed";
    expect(before.cards).toHaveLength(committed ? 1 : 0);
    expect(before.uploads[0].state).toBe(committed ? "completed" : "installed");
    expect(before.uploads[0].completed_at === null).toBe(!committed);
    const path = join(images(), String(before.uploads[0].filename));
    const queue = join(images(), ".pending-delete");
    await fs.mkdir(queue, { recursive: true });
    await fs.writeFile(join(queue, String(before.uploads[0].filename)), "");
    await run("maintenance");
    expect(await snapshot()).toEqual(before);
    expect(await contents(path)).toBe(bytes);
    expect(await contents(join(queue, String(before.uploads[0].filename)))).toBe("");
  },
  30000,
);

it.each(["upload", "card"])(
  "refuses cleanup from another process before killing an active %s writer",
  async (operation) => {
    if (operation === "card") await run("upload");
    const stop = operation === "upload" ? "linked" : "card-before-commit";
    await run(operation, stop, async () => {
      const before = await snapshot();
      expect(before.cards).toEqual([]);
      const name = String(before.uploads[0].filename);
      const queue = join(images(), ".pending-delete");
      await fs.mkdir(queue, { recursive: true });
      await fs.writeFile(join(queue, name), "");
      await run("contending-cleanup");
      expect(await snapshot()).toEqual(before);
      expect(await contents(join(images(), name))).toBe(bytes);
      expect(await contents(join(queue, name))).toBe("");
    });
    const before = await snapshot();
    expect(before.cards).toEqual([]);
    expect(before.uploads[0].state).toBe(operation === "upload" ? "pending" : "installed");
    await run("maintenance");
    expect(await snapshot()).toEqual(before);
    const name = String(before.uploads[0].filename);
    expect(await contents(join(images(), name))).toBe(bytes);
    expect(await contents(join(images(), ".pending-delete", name))).toBe("");
  },
  30000,
);

it.each([
  "archive-file-synced",
  "linked",
  ...(process.platform === "win32" ? [] : ["archive-synced"]),
  "live-unlinked",
  "archive-complete",
])(
  "resumes exclusive archiving after process death at %s",
  async (stop) => {
    const name = "00000000-0000-4000-8000-000000000001.svg";
    await fs.mkdir(images(), { recursive: true });
    const live = join(images(), name);
    const retained = join(images(), ".retained", name);
    await fs.writeFile(live, bytes);
    await fs.utimes(live, new Date(0), new Date(0));
    const original = await fs.lstat(live, { bigint: true });
    await run("archive", stop);
    expect((await contents(live)) ?? (await contents(retained))).toBe(bytes);
    await run("maintenance");
    expect(await contents(live)).toBe(null);
    expect(await contents(retained)).toBe(bytes);
    const archived = await fs.lstat(retained, { bigint: true });
    expect([archived.dev, archived.ino]).toEqual([original.dev, original.ino]);
    expect((await snapshot()).uploads).toEqual([]);
  },
  30000,
);

it.each([
  "request-file-synced",
  ...(process.platform === "win32" ? [] : ["request-directory-synced"]),
  "delete-committed",
  "live-removed",
  "archive-removed",
  ...(process.platform === "win32" ? [] : ["images-synced", "archive-synced"]),
  "request-removed",
  "deletion-complete",
  ...(process.platform === "win32" ? [] : ["request-ack-synced"]),
])(
  "retries durable deletion after process death at %s",
  async (stop) => {
    await run("upload");
    await run("card");
    const initial = await snapshot();
    const name = String(initial.uploads[0].filename);
    const live = join(images(), name);
    const retained = join(images(), ".retained", name);
    const request = join(images(), ".pending-delete", name);
    await fs.mkdir(join(images(), ".retained"));
    await fs.link(live, retained);
    await run("delete", stop);
    const before = await snapshot();
    const committed = !["request-file-synced", "request-directory-synced"].includes(stop);
    expect(before.cards).toHaveLength(committed ? 0 : 1);
    expect(before.uploads).toEqual(initial.uploads);
    if (!committed) {
      expect(await contents(live)).toBe(bytes);
      expect(await contents(retained)).toBe(bytes);
    }
    expect(await contents(request)).toBe(
      ["request-removed", "request-ack-synced", "deletion-complete"].includes(stop) ? null : "",
    );
    await run("maintenance");
    expect(await snapshot()).toEqual(before);
    expect(await contents(live)).toBe(committed ? null : bytes);
    expect(await contents(retained)).toBe(committed ? null : bytes);
    expect(await contents(request)).toBe(committed ? null : "");
    if (!committed) {
      await run("delete");
      expect((await snapshot()).cards).toEqual([]);
      expect(await contents(request)).toBe(null);
      expect(await contents(live)).toBe(null);
      expect(await contents(retained)).toBe(null);
    }
  },
  30000,
);
