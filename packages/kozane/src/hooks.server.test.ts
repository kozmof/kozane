import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ root: null as string | null }));
// An in-memory database bypasses the schema gate. Test file-backed databases separately.
vi.mock("./db/internal/config", () => ({
  getWorkspaceRoot: () => state.root,
  getDBURL: () => ":memory:",
}));
vi.mock("./lib/server/service-database", () => ({
  getServiceDb: vi.fn(async () => ({ ready: true })),
}));
vi.mock("./lib/server/local-claim-startup", () => ({
  reportPendingLocalClaims: vi.fn(async () => undefined),
}));

const scheduleHistoryWarmup = vi.hoisted(() => vi.fn());
vi.mock("./lib/server/history-warmup", () => ({ scheduleHistoryWarmup }));

import { handle } from "./hooks.server";
import { AUTH_FAILURE_LIMIT, _resetAuthFailuresForTest } from "./lib/server/security";
import { SERVER_STATE_FILE } from "./lib/server/runtime-state";

function workspace(apiKey?: string): string {
  const root = mkdtempSync(join(tmpdir(), "kozane-hook-"));
  mkdirSync(join(root, ".kozane"));
  if (apiKey) {
    writeFileSync(
      join(root, ".kozane", "api.json"),
      JSON.stringify({ apiKey, createdAt: new Date().toISOString() }),
    );
  }
  return root;
}

function event(url = "http://localhost/", headers?: HeadersInit) {
  const cookies = new Map<string, string>();
  return {
    url: new URL(url),
    request: new Request(url, { headers }),
    locals: {},
    cookies: {
      get: (name: string) => cookies.get(name),
      set: (name: string, value: string) => cookies.set(name, value),
      serialize: (name: string, value: string) =>
        `${name}=${value}; Path=/; HttpOnly; SameSite=Strict`,
    },
    getClientAddress: () => "127.0.0.1",
  };
}

describe("production request hook", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.HOST = "127.0.0.1";
    delete process.env.KOZANE_LOG_REQUESTS;
    state.root = workspace();
    _resetAuthFailuresForTest();
  });

  it("prepares history only after an admitted request has its response", async () => {
    scheduleHistoryWarmup.mockClear();
    const resolve = vi.fn(async () => {
      expect(scheduleHistoryWarmup).not.toHaveBeenCalled();
      return new Response("ok");
    });
    await handle({ event: event() as never, resolve: resolve as never });
    expect(scheduleHistoryWarmup).toHaveBeenCalledOnce();

    state.root = workspace("secret");
    await handle({ event: event("http://localhost/api") as never, resolve: resolve as never });
    expect(scheduleHistoryWarmup).toHaveBeenCalledOnce();
  });

  it("does not log successful requests by default", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await handle({
      event: event() as never,
      resolve: vi.fn(async () => new Response("ok")) as never,
    });
    expect(log).not.toHaveBeenCalled();
  });

  it("logs successful requests when request logging is enabled", async () => {
    process.env.KOZANE_LOG_REQUESTS = "1";
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await handle({
      event: event("http://localhost/namespace") as never,
      resolve: vi.fn(async () => new Response("ok")) as never,
    });
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      level: "info",
      event: "http_request",
      method: "GET",
      path: "/namespace",
      status: 200,
    });
  });

  it("still authenticates a running server whose environment carries the export flag", async () => {
    // The export bypass is for prerendering only. Outside a build, a stray `KOZANE_SSG=1`
    // must not open the gates of a key-protected workspace.
    process.env.KOZANE_SSG = "1";
    try {
      state.root = workspace("secret");
      const resolver = vi.fn(async () => new Response("ok"));
      const response = await handle({
        event: event("http://localhost/api") as never,
        resolve: resolver as never,
      });

      expect(response.status).toBe(401);
      expect(resolver).not.toHaveBeenCalled();
    } finally {
      delete process.env.KOZANE_SSG;
    }
  });

  it("answers 503 naming the file when the API key cannot be read", async () => {
    const root = workspace();
    // Report malformed hand-edited key files as workspace errors.
    writeFileSync(join(root, ".kozane", "api.json"), "{not json");
    state.root = root;

    const resolver = vi.fn();
    const response = await handle({
      event: event() as never,
      resolve: resolver as never,
    });

    expect(response.status).toBe(503);
    expect(await response.text()).toContain("api.json");
    // Reject an invalid key before reaching the app.
    expect(resolver).not.toHaveBeenCalled();
  });

  it("serves normally again once a malformed API key file is repaired", async () => {
    const root = workspace();
    const path = join(root, ".kozane", "api.json");
    writeFileSync(path, "{not json");
    state.root = root;
    expect((await handle({ event: event() as never, resolve: vi.fn() as never })).status).toBe(503);

    // Do not cache malformed keys. A repaired file must work on the next request.
    writeFileSync(path, JSON.stringify({ apiKey: "fixed", createdAt: new Date().toISOString() }));

    const response = await handle({
      event: event("http://localhost/", { authorization: "Bearer fixed" }) as never,
      resolve: vi.fn(async () => new Response("ok")) as never,
    });
    expect(response.status).toBe(200);
  });

  it("fails closed when a remotely bound server has no API key", async () => {
    process.env.HOST = "0.0.0.0";
    const response = await handle({
      event: event() as never,
      resolve: vi.fn() as never,
    });
    expect(response.status).toBe(503);
    expect(await response.text()).toContain("requires a Kozane API key");
  });

  it("fails closed over HTTP when remotely bound", async () => {
    process.env.HOST = "0.0.0.0";
    state.root = workspace("secret");
    const response = await handle({
      event: event("http://example.test/", { authorization: "Bearer secret" }) as never,
      resolve: vi.fn() as never,
    });
    expect(response.status).toBe(426);
    expect(await response.text()).toContain("requires HTTPS");
  });

  it("accepts authenticated HTTPS when remotely bound", async () => {
    process.env.HOST = "0.0.0.0";
    state.root = workspace("secret");
    const resolve = vi.fn(async () => new Response("ok"));
    const response = await handle({
      event: event("https://example.test/", { authorization: "Bearer secret" }) as never,
      resolve: resolve as never,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-request-id")).toBeTruthy();
    expect(resolve).toHaveBeenCalledOnce();
  });

  it("returns 401 to unauthenticated API clients and authenticates a valid bearer key", async () => {
    state.root = workspace("secret");
    const unauthorized = await handle({
      event: event("http://localhost/", { accept: "application/json" }) as never,
      resolve: vi.fn() as never,
    });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("www-authenticate")).toBe('Bearer realm="Kozane"');

    const resolve = vi.fn(async () => new Response("ok"));
    const authenticated = await handle({
      event: event("http://localhost/", { authorization: "Bearer secret" }) as never,
      resolve: resolve as never,
    });
    expect(authenticated.status).toBe(200);
    expect(authenticated.headers.get("x-frame-options")).toBe("DENY");
    expect(resolve).toHaveBeenCalledOnce();
  });

  it("redirects an unauthenticated browser navigation to the login page", async () => {
    state.root = workspace("secret");
    const response = await handle({
      event: event("http://localhost/namespace?view=all", { accept: "text/html" }) as never,
      resolve: vi.fn() as never,
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "/login?next=" + encodeURIComponent("/namespace?view=all"),
    );
  });

  it("lets the login page through without a valid key", async () => {
    state.root = workspace("secret");
    const resolve = vi.fn(async () => new Response("login"));
    const response = await handle({
      event: event("http://localhost/login?next=%2F", { accept: "text/html" }) as never,
      resolve: resolve as never,
    });
    expect(response.status).toBe(200);
    expect(resolve).toHaveBeenCalledOnce();
  });

  it("returns 429 rather than redirecting once the failure limit trips", async () => {
    state.root = workspace("secret");
    let last: Response | undefined;
    for (let i = 0; i <= AUTH_FAILURE_LIMIT; i++) {
      last = await handle({
        event: event("http://localhost/", { accept: "text/html" }) as never,
        resolve: vi.fn() as never,
      });
    }
    expect(last?.status).toBe(429);
    expect(last?.headers.get("retry-after")).toBeTruthy();
  });

  it("exchanges a query key for a protected cookie and clean redirect", async () => {
    state.root = workspace("secret");
    const response = await handle({
      event: event("http://localhost/namespace?api_key=secret&view=all") as never,
      resolve: vi.fn() as never,
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/namespace?view=all");
    expect(response.headers.get("set-cookie")).toBe(
      "kozane_api_key=secret; Path=/; HttpOnly; SameSite=Strict",
    );
  });
});

/**
 * Verify Host validation for keyless loopback workspaces. DNS rebinding must not let an
 * arbitrary hostname read the board through GET requests, which the CSRF origin check does
 * not cover.
 */
describe("keyless workspace host gate", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.HOST = "127.0.0.1";
    delete process.env.KOZANE_ALLOWED_HOSTS;
    state.root = workspace();
    _resetAuthFailuresForTest();
  });

  it("serves a request that arrived on a loopback name", async () => {
    const response = await handle({
      event: event("http://localhost/", { host: "127.0.0.1:17173" }) as never,
      resolve: vi.fn(async () => new Response("ok")) as never,
    });
    expect(response.status).toBe(200);
  });

  it("refuses a request that arrived under someone else's name", async () => {
    const resolve = vi.fn(async () => new Response("ok"));
    const response = await handle({
      event: event("http://localhost/", { host: "attacker.example" }) as never,
      resolve: resolve as never,
    });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("attacker.example");
    // The board was never assembled, let alone sent.
    expect(resolve).not.toHaveBeenCalled();
  });

  it("serves a host named in KOZANE_ALLOWED_HOSTS", async () => {
    process.env.KOZANE_ALLOWED_HOSTS = "kozane.local";
    const response = await handle({
      event: event("http://localhost/", { host: "kozane.local" }) as never,
      resolve: vi.fn(async () => new Response("ok")) as never,
    });
    expect(response.status).toBe(200);
  });

  // Allow named hosts when a key is configured so reverse proxies work. Authentication
  // protects this mode, and the loopback cookie is not sent to a different origin.
  it("does not apply to a workspace that has an API key", async () => {
    state.root = workspace("secret");
    const response = await handle({
      event: event("http://kozane.example/", {
        host: "kozane.example",
        authorization: "Bearer secret",
      }) as never,
      resolve: vi.fn(async () => new Response("ok")) as never,
    });
    expect(response.status).toBe(200);
  });
});

/**
 * Verify that repeated workspace reservations share one process exit listener. Tests reserve
 * multiple workspaces even though production caches one root.
 */
describe("workspace reservation release hook", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.HOST = "127.0.0.1";
  });

  // More workspaces than Node's default listener limit, so a hook per reservation is the
  // difference between a count of one and a count over the threshold that warns.
  it("installs one exit listener however many workspaces it serves", async () => {
    // A fresh module instance, so the count below is the listeners this run installs rather
    // than whatever the tests above left behind.
    vi.resetModules();
    const { handle: freshHandle } = await import("./hooks.server");
    const before = process.listenerCount("exit");

    const roots: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      state.root = workspace();
      roots.push(state.root);
      const response = await freshHandle({
        event: event() as never,
        resolve: vi.fn(async () => new Response("ok")) as never,
      });
      expect(response.status).toBe(200);
    }

    expect(process.listenerCount("exit")).toBe(before + 1);

    // Register one exit hook for the current reservation. Previous reservations have already
    // been released.
    for (const root of roots.slice(0, -1)) {
      expect(existsSync(join(root, ".kozane", SERVER_STATE_FILE))).toBe(false);
    }
    expect(existsSync(join(roots[roots.length - 1], ".kozane", SERVER_STATE_FILE))).toBe(true);
  });
});
