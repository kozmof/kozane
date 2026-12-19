/** Prepare HTTP card splitting through the shared service action boundary. */
import {
  prepareServiceAction,
  type ServiceActionRecording,
  type ServiceActionResults,
} from "./service-actions.js";
import type { DB, ServiceContext } from "./database.js";

export type CardSquashActionRecording = ServiceActionRecording;
type CardSquashActionKind = Extract<keyof ServiceActionResults, "cards.squash">;

export function prepareCardSquashAction<K extends CardSquashActionKind>(options: {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly kind: K;
  readonly input: unknown;
  readonly recording?: CardSquashActionRecording;
}): ReturnType<typeof prepareServiceAction<K>> {
  const { db, context, kind, input, recording } = options;
  if (kind !== "cards.squash") throw Error("Invalid card squash action kind");
  return prepareServiceAction({ db, context, kind, input, recording });
}
