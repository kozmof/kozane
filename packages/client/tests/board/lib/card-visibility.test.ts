import { afterEach, expect, it, vi } from "vitest";
import { deferCardText } from "../../../src/board/lib/card-visibility.js";

afterEach(() => vi.unstubAllGlobals());

it("keeps unmeasured text visible and invalidates its height on layout changes", () => {
  const node = document.createElement("div");
  let resize!: ResizeObserverCallback;
  const observe = vi.fn(),
    unobserve = vi.fn();
  vi.stubGlobal("CSS", { supports: () => true });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        resize = callback;
      }
      observe = observe;
      unobserve = unobserve;
    },
  );
  const action = deferCardText(node, ["test", 200]);
  expect(observe).toHaveBeenCalledWith(node);
  expect(node.style.contentVisibility).toBeFalsy();
  resize(
    [
      {
        target: node,
        contentRect: new DOMRect(0, 0, 200, 72),
        borderBoxSize: [],
        contentBoxSize: [],
        devicePixelContentBoxSize: [],
      },
    ],
    {} as ResizeObserver,
  );
  expect(node.style.containIntrinsicHeight).toBe("72px");
  expect(node.style.contentVisibility).toBe("auto");
  action!.update();
  expect(node.style.contentVisibility).toBeFalsy();
  expect(observe).toHaveBeenCalledTimes(2);
  action!.destroy();
  expect(unobserve).toHaveBeenLastCalledWith(node);
});
