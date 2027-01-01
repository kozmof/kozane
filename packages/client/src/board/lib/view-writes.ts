import { operationKinds } from "../../client/operation-kinds.js";
import { ClientError, type KozaneClient } from "../../client/contract.js";
import { WriteOrder, writeKeysOf } from "./write-order.js";

/**
 * Bind UI mutation chains to one generation. Writes to the same card are sent in the order they
 * were made. `canWrite` decides when a write is made. A write that then waits for an earlier one is
 * still sent after the view closes or pauses, because the board already showed it as done. It is
 * refused only when the client itself can no longer take it.
 */
export function bindViewWrites<T extends Pick<KozaneClient, "version" | "state" | "capabilities">>(
  client: T,
  canWrite: () => boolean,
  order: WriteOrder = new WriteOrder(),
): T {
  const generation = client.version.generation;
  const wrapped = new Map<PropertyKey, object>();
  const refused = () => Promise.reject(new ClientError("unavailable", "The client is not ready"));
  /** Read-only clients answer every write themselves. */
  const stale = () =>
    client.capabilities.writable &&
    (client.version.generation !== generation || client.state.status !== "ready");
  return new Proxy(Object.create(null) as T, {
    get(_target, key) {
      const resource = Reflect.get(client, key, client);
      if (typeof key !== "string" || !Object.hasOwn(operationKinds, key) || !resource)
        return typeof resource === "function" ? resource.bind(client) : resource;
      let api = wrapped.get(key);
      if (!api) {
        // Use a separate target because adapter API objects can be frozen.
        api = new Proxy(
          {},
          {
            get(_empty, method) {
              const call = Reflect.get(resource, method, resource);
              if (typeof call !== "function") return call;
              const kinds = operationKinds[key as keyof typeof operationKinds];
              if (Object.hasOwn(kinds, method) && Reflect.get(kinds, method) === "read")
                return call.bind(resource);
              return (...args: unknown[]) => {
                if (stale() || (client.capabilities.writable && !canWrite())) return refused();
                return order.run(writeKeysOf(key, String(method), args), () =>
                  stale() ? refused() : call.apply(resource, args),
                );
              };
            },
          },
        );
        wrapped.set(key, api);
      }
      return api;
    },
  });
}
