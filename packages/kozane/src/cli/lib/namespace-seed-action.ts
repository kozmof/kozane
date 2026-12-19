/** Seed the initial namespace through one composition with bound shared identities. */
import { composeActionsV3, defineCompositionReader } from "@kozane/core/actions";
import { createServiceContext, type DB } from "../../db/database.js";
import { namespaceTable } from "../../db/schema.js";
import {
  runCliAction,
  prepareCliReferenceAction,
  type CliActionRecording,
} from "./reference-action.js";

const readers = {
  emptyNamespaces: defineCompositionReader({
    prepare(input: unknown): null {
      if (input !== null) throw Error("Invalid namespace seed check");
      return null;
    },
    async read(db) {
      if ((await db.select({ id: namespaceTable.id }).from(namespaceTable).limit(1)).length)
        throw Error("Namespace seeding requires an empty namespace table");
    },
  }),
};

/** Migrations precede seeding. Production baseline activation remains a separate boundary. */
export async function seedNamespaceWithActions(options: {
  readonly db: DB;
  readonly name: "main" | ":memory:";
  readonly recording?: CliActionRecording;
}) {
  const { db, name, recording } = options;
  if (name !== "main" && name !== ":memory:") throw Error("Invalid initial namespace name");
  const runtime = prepareCliReferenceAction(createServiceContext(), recording);
  const group = await runCliAction(db, runtime, (persistence) =>
    composeActionsV3({
      db,
      ...runtime,
      ...persistence,
      readers,
      operation: async (actions) => {
        await actions.read("emptyNamespaces", null);
        const created = (await actions.dispatch(["namespace"], "namespaces.create", {
          args: {},
          body: { name },
        })) as { id: string; name: string };
        await actions.dispatch(["default"], "namespaces.setDefault", {
          args: { namespaceId: created.id },
        });
        return { ...created, isDefault: true as const };
      },
    }),
  );
  return { namespace: group.result as { id: string; name: string; isDefault: true }, group };
}
