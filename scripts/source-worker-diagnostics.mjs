/** Preserve worker exit details that Vitest's generic pool error omits. */
import { appendFileSync, readFileSync, statfsSync } from "node:fs";
import { tmpdir } from "node:os";
import { relative } from "node:path";
import { ForksPoolWorker } from "vitest/node";

function memoryEvents() {
  try {
    return readFileSync("/sys/fs/cgroup/memory.events", "utf8").trim();
  } catch {
    return undefined;
  }
}

function resourceSnapshot(pid) {
  const result = {};
  for (const [name, file] of Object.entries({
    tasks: "/sys/fs/cgroup/pids.current",
    taskLimit: "/sys/fs/cgroup/pids.max",
    current: "/sys/fs/cgroup/memory.current",
    peak: "/sys/fs/cgroup/memory.peak",
    limit: "/sys/fs/cgroup/memory.max",
    events: "/sys/fs/cgroup/memory.events",
    legacyUsage: "/sys/fs/cgroup/memory/memory.usage_in_bytes",
    legacyLimit: "/sys/fs/cgroup/memory/memory.limit_in_bytes",
    legacyFailures: "/sys/fs/cgroup/memory/memory.failcnt",
    legacyOom: "/sys/fs/cgroup/memory/memory.oom_control",
  })) {
    try {
      result[name] = readFileSync(file, "utf8").trim();
    } catch {
      // Runner and local sandbox layouts differ. Diagnostics must stay optional.
    }
  }
  try {
    const { bavail, bsize, ffree } = statfsSync(tmpdir());
    result.tempBytesAvailable = bavail * bsize;
    result.tempInodesAvailable = ffree;
  } catch {
    // Filesystem statistics are optional on restricted runners.
  }
  if (pid) {
    try {
      result.worker = readFileSync(`/proc/${pid}/status`, "utf8")
        .split("\n")
        .filter((line) => /^(VmRSS|VmHWM|VmSize|Threads):/.test(line))
        .join("\n");
    } catch {
      // An exited worker may already have lost its proc entry.
    }
  }
  try {
    result.hostOom = readFileSync("/proc/vmstat", "utf8")
      .split("\n")
      .find((line) => line.startsWith("oom_kill "));
    result.hostMemory = readFileSync("/proc/meminfo", "utf8")
      .split("\n")
      .filter((line) => /^(MemTotal|MemAvailable|SwapFree):/.test(line))
      .join("\n");
  } catch {
    // Host counters supplement cgroup evidence where the runner exposes them.
  }
  return result;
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
    this.resourcesBefore = resourceSnapshot();
    this.lastResources = this.resourcesBefore;
  }

  async start() {
    this.started = performance.now();
    await super.start();
    this.pid = this.fork.pid;
    if (this.output) {
      this.memoryTimer = setInterval(() => {
        this.lastResources = resourceSnapshot(this.pid);
        record(this.output, {
          event: "worker-memory",
          pid: this.pid,
          files: this.files,
          resources: this.lastResources,
        });
      }, 5000);
      this.memoryTimer.unref();
    }
    super.on("message", (message) => {
      if (message?.__vitest_worker_response__ && message.type === "testfileFinished")
        this.finished = true;
    });
    super.on("exit", (code, signal) => {
      clearInterval(this.memoryTimer);
      const expected = this.stopping && this.finished && (code === null || code === 0);
      const event = {
        event: "worker-exit",
        elapsedMs: Math.round(performance.now() - this.started),
        files: this.files,
        expected,
        stopRequested: this.stopping,
        code,
        signal,
        memoryBefore: this.memoryBefore,
        memoryAfter: memoryEvents(),
        pid: this.pid,
        resourcesBefore: this.resourcesBefore,
        resourcesLastSample: this.lastResources,
        resourcesAfter: resourceSnapshot(this.pid),
      };
      record(this.output, event);
      if (!expected) console.error(`[source-worker] Unexpected exit: ${JSON.stringify(event)}`);
    });
  }

  send(message) {
    if (message.type === "run" || message.type === "collect") {
      this.finished = false;
      this.stopping = false;
      this.files = message.context.files.map((file) => relative(this.root, file.filepath));
      this.lastResources = resourceSnapshot(this.pid);
      record(this.output, {
        event: "worker-run",
        files: this.files,
        pid: this.pid,
        execArgv: this.execArgv,
        resources: this.lastResources,
      });
    }
    return super.send(message);
  }

  async stop() {
    this.stopping = true;
    clearInterval(this.memoryTimer);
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
    this.hooks = new WeakMap();
  }

  onInit(context) {
    this.output = process.env.KOZANE_SOURCE_DIAGNOSTICS;
    this.root = context.config.root;
    this.completed = 0;
    // The controller can report progress even when a fork blocks its own event loop.
    if (this.output)
      this.progressTimer = setInterval(() => {
        const progress = {
          event: "shard-progress",
          completed: this.completed,
          pending: [...this.pending.values()],
        };
        record(this.output, progress);
        console.log(`[source-shard] ${JSON.stringify(progress)}`);
      }, 60_000).unref();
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

  onTestCaseResult(test) {
    // A blocked synchronous test can delay its own ready event. Don't blame the prior case.
    const current = this.pending.get(test.module.moduleId);
    if (current?.test === test.fullName) delete current.test;
  }

  onHookStart({ entity, name }) {
    this.hooks.set(entity, performance.now());
    const current = this.pending.get(entity.moduleId ?? entity.module.moduleId);
    if (current) current.hook = name;
  }

  onHookEnd({ entity, name }) {
    const start = this.hooks.get(entity);
    this.hooks.delete(entity);
    const current = this.pending.get(entity.moduleId ?? entity.module.moduleId);
    if (current) delete current.hook;
    if (start === undefined) return;
    // Vitest batches reporter events. Record slow observed intervals only.
    const elapsedMs = Math.round(performance.now() - start);
    if (elapsedMs >= 1000)
      record(this.output, {
        event: "slow-hook",
        file: relative(this.root, entity.moduleId ?? entity.module.moduleId),
        test: entity.fullName,
        hook: name,
        elapsedMs,
      });
  }

  onTestModuleEnd(module) {
    this.completed++;
    this.pending.delete(module.moduleId);
    record(this.output, {
      event: "suite-end",
      file: relative(this.root, module.moduleId),
      state: module.state(),
    });
  }

  onCoverage() {
    if (this.output)
      console.log(`[source-shard] Coverage collected after ${this.completed} suites`);
  }

  onTestRunEnd(_modules, errors, reason) {
    clearInterval(this.progressTimer);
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
