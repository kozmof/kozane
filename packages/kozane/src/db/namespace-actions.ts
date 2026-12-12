/** Prepare namespace writes through the shared service action boundary. */
import {
  prepareServiceAction,
  type ServiceActionRecording,
  type ServiceActionResults,
} from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

export type NamespaceActionRecording = ServiceActionRecording;
type NamespaceActionKind = Extract<
  keyof ServiceActionResults,
  "namespaces.create" | "namespaces.rename" | "namespaces.remove" | "namespaces.setDefault"
>;

export function prepareNamespaceAction<K extends NamespaceActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: NamespaceActionRecording;
}): ReturnType<typeof prepareServiceAction<K>> {
  const { db, context, kind, input, recording } = options;
  if (
    ![
      "namespaces.create",
      "namespaces.rename",
      "namespaces.remove",
      "namespaces.setDefault",
    ].includes(kind)
  )
    throw Error("Invalid namespace action kind");
  return prepareServiceAction({ db, context, kind, input, recording });
}
