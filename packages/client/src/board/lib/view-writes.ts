import { operationKinds } from "../../client/operation-kinds.js";
import { ClientError, type KozaneClient } from "../../client/contract.js";
import { WriteOrder, writeKeysOf } from "./write-order.js";

/**
 * Bind UI mutation chains to one generation and check readiness at every dispatch. Writes to the
 * same card are dispatched in the order they were made.
 */
export function bindViewWrites<T extends Pick<KozaneClient, "version" | "state" | "capabilities">>(
  client: T,
  canWrite: () => boolean,
): T {
  const generation = client.version.generation;
  const wrapped = new Map<PropertyKey, object>();
  const order = new WriteOrder();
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
              return (...args: unknown[]) =>
                order.run(writeKeysOf(key, String(method), args), () => {
                  if (
                    client.capabilities.writable &&
                    (client.version.generation !== generation ||
                      client.state.status !== "ready" ||
                      !canWrite())
                  ) {
                    return Promise.reject(
                      new ClientError("unavailable", "The client is not ready"),
                    );
                  }
                  return call.apply(resource, args);
                });
            },
          },
        );
        wrapped.set(key, api);
      }
      return api;
    },
  });
}
