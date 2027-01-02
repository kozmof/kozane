/** Prepare namespace writes through the shared service action boundary. */
import { prepareHostedServiceAction, type ServiceActionResults } from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

type NamespaceActionKind = Extract<
  keyof ServiceActionResults,
  "namespaces.create" | "namespaces.rename" | "namespaces.remove" | "namespaces.setDefault"
>;

export function prepareNamespaceAction<K extends NamespaceActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
}): ReturnType<typeof prepareHostedServiceAction<K>> {
  const { db, context, kind, input } = options;
  if (
    ![
      "namespaces.create",
      "namespaces.rename",
      "namespaces.remove",
      "namespaces.setDefault",
    ].includes(kind)
  )
    throw Error("Invalid namespace action kind");
  return prepareHostedServiceAction({ db, context, kind, input });
}
