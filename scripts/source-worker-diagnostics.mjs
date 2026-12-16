/** Preserve worker exit details that Vitest's generic pool error omits. */
import { appendFileSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { ForksPoolWorker } from "vitest/node";

function memoryEvents() {
  try {
    return readFileSync("/sys/fs/cgroup/memory.events", "utf8").trim();
  } catch {
    return undefined;
  }
}

function record(file, event) {
  if (file)
    appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), ...event }) + "\n");
}

class DiagnosticForksPoolWorker extends ForksPoolWorker {
  constructor(options) {
    super(options);
    this.root = options.project.vitest.config.root;
    this.output = options.env.KOZANE_SOURCE_DIAGNOSTICS;
    this.stopping = false;
    this.finished = false;
    this.files = [];
    this.memoryBefore = memoryEvents();
  }

  async start() {
    await super.start();
    super.on("message", (message) => {
      if (message?.__vitest_worker_response__ && message.type === "testfileFinished")
        this.finished = true;
    });
    super.on("exit", (code, signal) => {
      const expected = this.stopping && this.finished && (code === null || code === 0);
      const event = {
        event: "worker-exit",
        files: this.files,
        expected,
        stopRequested: this.stopping,
        code,
        signal,
        memoryBefore: this.memoryBefore,
        memoryAfter: memoryEvents(),
      };
      record(this.output, event);
      if (!expected) console.error(`[source-worker] Unexpected exit: ${JSON.stringify(event)}`);
    });
  }

  send(message) {
    if (message.type === "run" || message.type === "collect") {
      this.finished = false;
      this.files = message.context.files.map((file) => relative(this.root, file.filepath));
      record(this.output, { event: "worker-run", files: this.files });
    }
    return super.send(message);
  }

  async stop() {
    this.stopping = true;
    return super.stop();
  }
}

// Keep Vitest's native process isolation, scheduling and failure behavior.
export const sourceWorkerPool = {
  name: "source-forks",
  createPoolWorker: (options) => new DiagnosticForksPoolWorker(options),
};

export default class SourceWorkerDiagnostics {
  constructor() {
    this.pending = new Map();
  }

  onInit(context) {
    this.output = process.env.KOZANE_SOURCE_DIAGNOSTICS;
    this.root = context.config.root;
  }

  onTestModuleQueued(module) {
    const file = relative(this.root, module.moduleId);
    this.pending.set(module.moduleId, { file, phase: "loading" });
    record(this.output, { event: "suite-loading", file });
  }

  onTestModuleStart(module) {
    const file = relative(this.root, module.moduleId);
    this.pending.set(module.moduleId, { file, phase: "running" });
    record(this.output, { event: "suite-start", file });
  }

  onTestCaseReady(test) {
    const current = this.pending.get(test.module.moduleId);
    if (current) current.test = test.fullName;
    record(this.output, {
      event: "test-start",
      file: relative(this.root, test.module.moduleId),
      test: test.fullName,
    });
  }

  onTestModuleEnd(module) {
    this.pending.delete(module.moduleId);
    record(this.output, {
      event: "suite-end",
      file: relative(this.root, module.moduleId),
      state: module.state(),
    });
  }

  onTestRunEnd(_modules, errors, reason) {
    const pending = [...this.pending.values()];
    record(this.output, {
      event: "run-end",
      reason,
      pending,
      errors: errors.map((error) => ({ name: error.name, message: error.message })),
    });
    for (const suite of pending)
      console.error(`[source-worker] Unfinished suite: ${JSON.stringify(suite)}`);
  }
}
