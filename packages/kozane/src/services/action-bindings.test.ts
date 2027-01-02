import { describe, expect, it, vi } from "vitest";
import {
  ActionBindingError,
  actionBindingPath,
  createActionBindings,
  type ActionBindingMap,
} from "../../../core/src/actions/bindings.js";
import { bindings as recoveryBindings } from "../../../core/src/actions/recovery-action-data.js";
import {
  INPUT_MAX_NODES,
  INPUT_MAX_STRING_UNITS,
} from "../../../core/src/services/prepare-input.js";

const path = (key: string) => actionBindingPath("cards.squash", "source-card", key);
function recording() {
  let next = 0;
  const allocateId = vi.fn(() => `id-${++next}`);
  const now = vi.fn(() => 1_800_000_000);
  return { allocateId, now, bindings: createActionBindings({ mode: "record", allocateId, now }) };
}

describe("action allocation bindings", () => {
  it.each(["record", "replay"] as const)(
    "retains the first %s mode returned by a getter",
    (mode) => {
      const allocateId = vi.fn(() => "recorded-id");
      const now = vi.fn(() => 123);
      const saved: ActionBindingMap = {
        id: { type: "entity-id", value: "saved-id" },
        clock: { type: "clock", value: 456 },
      };
      const getter = vi
        .fn()
        .mockReturnValueOnce(mode)
        .mockReturnValue(mode === "record" ? "replay" : "record");
      const options = { mode, allocateId, now, bindings: saved };
      Object.defineProperty(options, "mode", { get: getter });
      const provider = createActionBindings(options);
      expect(getter).toHaveBeenCalledOnce();
      expect(provider.mode).toBe(mode);
      expect(provider.entityId("id")).toBe(mode === "record" ? "recorded-id" : "saved-id");
      expect(provider.clock("clock")).toBe(mode === "record" ? 123 : 456);
      expect(allocateId).toHaveBeenCalledTimes(mode === "record" ? 1 : 0);
      expect(now).toHaveBeenCalledTimes(mode === "record" ? 1 : 0);
      if (mode === "replay") {
        expect(() => provider.entityId("unbound")).toThrow("Unbound replay allocation");
        expect(provider.snapshot()).toEqual(saved);
      }
    },
  );

  it.each([undefined, null, "", "Record", 0, {}, Symbol("record")])(
    "refuses an invalid provider mode before reading sources: %s",
    (mode) => {
      const read = vi.fn(() => {
        throw new Error("source must not be read");
      });
      const options = {
        mode,
        get allocateId() {
          return read();
        },
        get now() {
          return read();
        },
        get bindings() {
          return read();
        },
      };
      expect(() =>
        createActionBindings(options as unknown as Parameters<typeof createActionBindings>[0]),
      ).toThrow(ActionBindingError);
      expect(read).not.toHaveBeenCalled();
    },
  );

  it.each(
    (["allocateId", "now"] as const).flatMap((field) =>
      [undefined, null, 1, "source", {}].map((value) => [field, value] as const),
    ),
  )("refuses a nonfunction %s source at construction (%s)", (field, value) => {
    const allocateId = vi.fn(() => "id");
    const now = vi.fn(() => 123);
    const options = { mode: "record" as const, allocateId, now };
    Reflect.set(options, field, value);
    expect(() => createActionBindings(options)).toThrow(ActionBindingError);
    expect(allocateId).not.toHaveBeenCalled();
    expect(now).not.toHaveBeenCalled();
  });

  it.each(
    ["entityId", "childId", "clock"].flatMap((outer) =>
      ["entityId", "childId", "clock"].map((inner) => [outer, inner] as const),
    ) as readonly (readonly ["entityId" | "childId" | "clock", "entityId" | "childId" | "clock"])[],
  )("refuses reentrant %s allocation through %s at the same path", (outer, inner) => {
    const nested = vi.fn();
    const source = vi.fn(() => {
      if (source.mock.calls.length === 1) {
        try {
          record[inner]("pending");
        } catch (cause) {
          nested(cause);
        }
      }
      return source.mock.calls.length;
    });
    const record = createActionBindings({
      mode: "record",
      allocateId: () => `id-${source()}`,
      now: source,
    });
    const result = record[outer]("pending");
    expect(nested).toHaveBeenCalledWith(expect.any(ActionBindingError));
    expect(source).toHaveBeenCalledOnce();
    const snapshot = record.snapshot();
    expect(Object.keys(snapshot)).toEqual(["pending"]);
    expect(record[outer]("pending")).toBe(result);
    expect(createActionBindings({ mode: "replay", bindings: snapshot })[outer]("pending")).toBe(
      result,
    );
  });

  it("releases an unfinished path after its source throws and preserves earlier allocations", () => {
    const failure = new Error("allocation source failed");
    const allocateId = vi
      .fn()
      .mockReturnValueOnce("earlier")
      .mockImplementationOnce(() => {
        throw failure;
      })
      .mockReturnValue("retry");
    const record = createActionBindings({ mode: "record", allocateId, now: () => 123 });
    record.entityId("earlier");
    expect(() => record.entityId("pending")).toThrow(failure);
    expect(record.snapshot()).toEqual({ earlier: { type: "entity-id", value: "earlier" } });
    expect(record.entityId("pending")).toBe("retry");
  });

  it("allows a source to resolve another path and retains both values for replay", () => {
    const record = createActionBindings({
      mode: "record",
      allocateId: () => `id-${record.clock("clock")}`,
      now: () => 123,
    });
    expect(record.entityId("id")).toBe("id-123");
    const replay = createActionBindings({ mode: "replay", bindings: record.snapshot() });
    expect(replay.clock("clock")).toBe(123);
    expect(replay.entityId("id")).toBe("id-123");
  });

  it.each(["map", "type", "value"] as const)(
    "refuses accessor-based replay %s fields without invoking them",
    (field) => {
      const getter = vi.fn(() =>
        field === "type"
          ? "entity-id"
          : field === "value"
            ? "original"
            : { type: "entity-id", value: "original" },
      );
      const binding = { type: "entity-id", value: "original" };
      const input = { a: binding };
      Object.defineProperty(field === "map" ? input : binding, field === "map" ? "a" : field, {
        get: getter,
        enumerable: true,
      });
      expect(() =>
        createActionBindings({ mode: "replay", bindings: input as ActionBindingMap }),
      ).toThrow(ActionBindingError);
      expect(getter).not.toHaveBeenCalled();
    },
  );

  it("never copies an unchecked second value from a replay getter", () => {
    const getter = vi.fn().mockReturnValueOnce("valid").mockReturnValue("invalid\0id");
    const binding = {
      type: "entity-id",
      get value() {
        return getter();
      },
    };
    expect(() =>
      createActionBindings({ mode: "replay", bindings: { a: binding } as ActionBindingMap }),
    ).toThrow(ActionBindingError);
    expect(getter).not.toHaveBeenCalled();
  });

  it.each([
    ["array map", (): unknown => []],
    ["primitive map", (): unknown => 1],
    ["class map", () => new Date()],
    ["inherited map", () => Object.create({ a: { type: "entity-id", value: "id" } })],
    [
      "hidden map entry",
      () => Object.defineProperty({}, "a", { value: { type: "entity-id", value: "id" } }),
    ],
    ["symbol map entry", () => ({ [Symbol("a")]: { type: "entity-id", value: "id" } })],
    ["array binding", () => ({ a: Object.assign([], { type: "entity-id", value: "id" }) })],
    ["inherited binding", () => ({ a: Object.create({ type: "entity-id", value: "id" }) })],
    ["extra binding field", () => ({ a: { type: "entity-id", value: "id", extra: 1 } })],
    [
      "hidden binding field",
      () => ({ a: Object.defineProperty({ type: "entity-id" }, "value", { value: "id" }) }),
    ],
    [
      "symbol binding field",
      () => ({ a: { type: "entity-id", value: "id", [Symbol("extra")]: 1 } }),
    ],
  ] as const)("refuses nonportable replay data: %s", (_label, input) => {
    expect(() =>
      createActionBindings({ mode: "replay", bindings: input() as ActionBindingMap }),
    ).toThrow(ActionBindingError);
  });

  it("preserves plain null-prototype maps and property-like binding paths", () => {
    const input = Object.create(null);
    input.__proto__ = Object.assign(Object.create(null), { type: "entity-id", value: "id" });
    const replay = createActionBindings({ mode: "replay", bindings: input });
    expect(replay.entityId("__proto__")).toBe("id");
    expect(recoveryBindings(replay.snapshot())).toEqual(replay.snapshot());
  });

  it("keeps node limits identical to recovery and refuses extra allocations without calling sources", () => {
    const allocateId = vi.fn(() => "id");
    const now = vi.fn(() => 1);
    const record = createActionBindings({ mode: "record", allocateId, now });
    const maximum = Math.floor((INPUT_MAX_NODES - 1) / 3);
    for (let index = 0; index < maximum; index++) record.entityId(String(index));
    const snapshot = record.snapshot();
    expect(recoveryBindings(snapshot)).toEqual(snapshot);
    expect(createActionBindings({ mode: "replay", bindings: snapshot }).snapshot()).toEqual(
      snapshot,
    );
    expect(() => record.clock("overflow")).toThrow("exceed input limits");
    expect(record.entityId("0")).toBe("id");
    expect(now).not.toHaveBeenCalled();
    expect(allocateId).toHaveBeenCalledTimes(maximum);
    expect(record.snapshot()).toEqual(snapshot);
    expect(() =>
      createActionBindings({
        mode: "replay",
        bindings: { ...snapshot, overflow: { type: "clock", value: 1 } },
      }),
    ).toThrow("exceed input limits");
  });

  it("counts field names, roles, paths and ID strings against the recovery string budget", () => {
    const key = "p".repeat(
      INPUT_MAX_STRING_UNITS - "typevalue".length - "entity-id".length - "id".length,
    );
    const f = recording();
    // Use a fixed two-unit ID so the exact boundary is independent of the fixture counter.
    const record = createActionBindings({ mode: "record", allocateId: () => "id", now: f.now });
    record.entityId(key);
    const snapshot = record.snapshot();
    expect(recoveryBindings(snapshot)).toEqual(snapshot);
    expect(createActionBindings({ mode: "replay", bindings: snapshot }).entityId(key)).toBe("id");
    expect(() => record.clock("overflow")).toThrow("exceed input limits");
    expect(f.now).not.toHaveBeenCalled();
    expect(record.snapshot()).toEqual(snapshot);
    expect(() =>
      createActionBindings({
        mode: "replay",
        bindings: { [key + "x"]: { type: "entity-id", value: "id" } },
      }),
    ).toThrow("exceed input limits");
    const fresh = recording();
    expect(() => fresh.bindings.entityId("x".repeat(INPUT_MAX_STRING_UNITS))).toThrow(
      "exceed input limits",
    );
    expect(fresh.allocateId).not.toHaveBeenCalled();
    expect(fresh.bindings.snapshot()).toEqual({});
  });

  it("does not retain an ID when its returned length exceeds the remaining string budget", () => {
    const allocateId = vi.fn(() => "id");
    const record = createActionBindings({ mode: "record", allocateId, now: () => 1 });
    const key = "p".repeat(INPUT_MAX_STRING_UNITS - "typevalue".length - "entity-id".length);
    expect(() => record.entityId(key)).toThrow("exceed input limits");
    expect(allocateId).toHaveBeenCalledOnce();
    expect(record.snapshot()).toEqual({});
    expect(record.entityId("short")).toBe("id");
    expect(recoveryBindings(record.snapshot())).toEqual(record.snapshot());
  });

  it("refuses non-string allocation paths without coercion or source calls", () => {
    const toString = vi.fn(() => "coerced");
    for (const path of [1, {}, { toString }, Symbol("path"), null, undefined]) {
      const f = recording();
      for (const allocate of [f.bindings.entityId, f.bindings.childId, f.bindings.clock])
        expect(() => allocate(path as unknown as string)).toThrow(ActionBindingError);
      expect(f.bindings.snapshot()).toEqual({});
      expect(f.allocateId).not.toHaveBeenCalled();
      expect(f.now).not.toHaveBeenCalled();
    }
    expect(toString).not.toHaveBeenCalled();
  });

  it("allocates each stable path once and keeps entity, child and clock roles distinct", () => {
    const f = recording();
    expect(f.bindings.entityId(path("card"))).toBe("id-1");
    expect(f.bindings.entityId(path("card"))).toBe("id-1");
    expect(f.bindings.childId(path("child"))).toBe("id-2");
    expect(f.bindings.clock(path("created-at"))).toBe(1_800_000_000);
    expect(f.bindings.clock(path("created-at"))).toBe(1_800_000_000);
    expect(f.allocateId).toHaveBeenCalledTimes(2);
    expect(f.now).toHaveBeenCalledOnce();
    expect(() => f.bindings.childId(path("card"))).toThrow(ActionBindingError);
  });

  it("replays after JSON transport in a different query order without allocation sources", () => {
    const f = recording();
    const a = f.bindings.entityId(path("card-a"));
    const b = f.bindings.entityId(path("card-b"));
    const child = f.bindings.childId(path("child-a"));
    const time = f.bindings.clock(path("created-at"));
    const original = f.bindings.snapshot();
    const replay = createActionBindings({
      mode: "replay",
      bindings: JSON.parse(JSON.stringify(original)),
    });
    expect(replay.entityId(path("card-b"))).toBe(b);
    expect(replay.childId(path("child-a"))).toBe(child);
    expect(replay.clock(path("created-at"))).toBe(time);
    expect(replay.entityId(path("card-a"))).toBe(a);
    expect(() => replay.childId(path("card-a"))).toThrow("Binding type changed");
    expect(replay.snapshot()).toEqual(original);
  });

  it("allows skipped branches but refuses every new allocation without changing the map", () => {
    const f = recording();
    f.bindings.entityId(path("skipped"));
    const original = f.bindings.snapshot();
    const replay = createActionBindings({ mode: "replay", bindings: original });
    for (const allocate of [replay.entityId, replay.childId, replay.clock])
      expect(() => allocate(path("new-branch"))).toThrow("Unbound replay allocation");
    expect(replay.snapshot()).toEqual(original);
    expect(f.allocateId).toHaveBeenCalledOnce();
    expect(f.now).not.toHaveBeenCalled();
  });

  it("copies replay bindings and returns immutable independent snapshots", () => {
    const source = { [path("a")]: { type: "entity-id", value: "original" } } as const;
    const replay = createActionBindings({ mode: "replay", bindings: source });
    const snapshot = replay.snapshot();
    Reflect.set(source[path("a")], "value", "changed");
    expect(replay.entityId(path("a"))).toBe("original");
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot[path("a")])).toBe(true);
    const f = recording();
    const earlier = f.bindings.snapshot();
    f.bindings.entityId(path("b"));
    expect(earlier).toEqual({});
  });

  it("keeps replay mode after the caller changes the provider options", () => {
    const options = {
      mode: "replay" as const,
      bindings: { [path("original")]: { type: "entity-id", value: "original" } } as const,
    };
    const replay = createActionBindings(options);
    const allocateId = vi.fn(() => "unexpected-id");
    const now = vi.fn(() => 123);
    Reflect.set(options, "mode", "record");
    Reflect.set(options, "allocateId", allocateId);
    Reflect.set(options, "now", now);
    expect(replay.mode).toBe("replay");
    expect(replay.entityId(path("original"))).toBe("original");
    for (const allocate of [replay.entityId, replay.childId, replay.clock])
      expect(() => allocate(path("new"))).toThrow("Unbound replay allocation");
    expect(replay.snapshot()).toEqual({
      [path("original")]: { type: "entity-id", value: "original" },
    });
    expect(allocateId).not.toHaveBeenCalled();
    expect(now).not.toHaveBeenCalled();
  });

  it("keeps recording sources after the caller replaces them or changes the mode", () => {
    let next = 0;
    const allocateId = vi.fn(() => `original-${++next}`);
    const now = vi.fn(() => 123);
    const options = { mode: "record" as const, allocateId, now };
    const record = createActionBindings(options);
    const replacementId = vi.fn(() => "replacement");
    const replacementTime = vi.fn(() => 456);
    options.allocateId = replacementId;
    options.now = replacementTime;
    expect(record.entityId(path("entity"))).toBe("original-1");
    expect(record.clock(path("time"))).toBe(123);
    Reflect.set(options, "mode", "replay");
    expect(record.childId(path("child"))).toBe("original-2");
    expect(record.mode).toBe("record");
    expect(allocateId).toHaveBeenCalledTimes(2);
    expect(now).toHaveBeenCalledOnce();
    expect(replacementId).not.toHaveBeenCalled();
    expect(replacementTime).not.toHaveBeenCalled();
  });

  it.each([
    { type: "entity-id", value: "" },
    { type: "child-id", value: 5 },
    { type: "clock", value: NaN },
    { type: "clock", value: Infinity },
    { type: "clock", value: 1.5 },
    { type: "clock", value: Number.MAX_SAFE_INTEGER + 1 },
    { type: "unknown", value: "id" },
    null,
  ])("refuses malformed recorded bindings %s", (binding) => {
    expect(() =>
      createActionBindings({ mode: "replay", bindings: { a: binding } as ActionBindingMap }),
    ).toThrow(ActionBindingError);
  });

  it("does not retain invalid fresh allocations", () => {
    const bindings = createActionBindings({ mode: "record", allocateId: () => "", now: () => NaN });
    expect(() => bindings.entityId(path("id"))).toThrow("Invalid allocation");
    expect(() => bindings.clock(path("time"))).toThrow("Invalid allocation");
    expect(bindings.snapshot()).toEqual({});
  });

  it.each([" ", "\0id", "bad\ud800", "id\udc00", "x".repeat(1001)])(
    "refuses IDs that recovery cannot retain: %j",
    (value) => {
      for (const type of ["entity-id", "child-id"] as const) {
        const bindings = createActionBindings({
          mode: "record",
          allocateId: () => value,
          now: () => 1,
        });
        const allocate = type === "entity-id" ? bindings.entityId : bindings.childId;
        expect(() => allocate(path("invalid"))).toThrow("Invalid allocation");
        expect(bindings.snapshot()).toEqual({});
        expect(() =>
          createActionBindings({ mode: "replay", bindings: { a: { type, value } } }),
        ).toThrow("Invalid recorded binding");
      }
    },
  );

  it.each([" padded id ", "🪁".repeat(500), "x".repeat(1000), "__proto__"])(
    "preserves accepted IDs without trimming or normalizing them: %j",
    (value) => {
      const record = createActionBindings({
        mode: "record",
        allocateId: () => value,
        now: () => 1,
      });
      expect(record.entityId(path("id"))).toBe(value);
      const replay = createActionBindings({
        mode: "replay",
        bindings: JSON.parse(JSON.stringify(record.snapshot())),
      });
      expect(replay.entityId(path("id"))).toBe(value);
      expect(recoveryBindings(record.snapshot())).toEqual(replay.snapshot());
    },
  );

  it("uses collision-free paths and safely stores property-like keys", () => {
    expect(actionBindingPath("cards.create", "a/b", "c")).not.toBe(
      actionBindingPath("cards.create", "a", "b/c"),
    );
    const f = recording();
    const id = f.bindings.entityId("__proto__");
    const replay = createActionBindings({ mode: "replay", bindings: f.bindings.snapshot() });
    expect(replay.entityId("__proto__")).toBe(id);
    expect(() => actionBindingPath("cards.create")).toThrow(ActionBindingError);
    expect(() => actionBindingPath("", "id")).toThrow(ActionBindingError);
    expect(() => actionBindingPath("cards.create", "")).toThrow(ActionBindingError);
    expect(() => f.bindings.entityId("")).toThrow(ActionBindingError);
  });
});
