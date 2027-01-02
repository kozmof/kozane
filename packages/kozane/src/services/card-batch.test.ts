import { expect, it } from "vitest";
import { createTestDB } from "../test-utils/db.js";
import { bindCapturedServiceFixture } from "../test-utils/service-action-capture.js";
import { createNamespace } from "../db/api/namespace.js";
import { getDefaultPartition } from "../db/api/partition.js";
import { getDefaultLayer } from "../db/api/layer.js";
import { cardTable, inventoryTable } from "../db/schema.js";
import { createServiceContext } from "./context.js";

it("accepts repeated segments and rolls back all batch writes on later failure", async () => {
  const db = await createTestDB();
  const namespaceId = await createNamespace({ db, name: "Batch" });
  const partition = await getDefaultPartition({ db, namespaceId });
  const layer = await getDefaultLayer({ db, namespaceId });
  const input = { partitionId: partition!.id, layerId: layer!.id, contents: ["same", "same"] };
  const history = bindCapturedServiceFixture(db);
  await expect(
    history.compose(createServiceContext(), {}, async (actions) => {
      const batch = (await actions.dispatch(["batch"], "cards.createBatch", {
        args: { namespaceId },
        body: input,
      })) as { ids: string[] };
      expect(batch.ids).toHaveLength(2);
      throw new Error("reference composition failed");
    }),
  ).rejects.toThrow("reference composition failed");
  expect(await db.select().from(cardTable)).toEqual([]);
  expect(await db.select().from(inventoryTable)).toEqual([]);
  expect(history.groups).toEqual([]);
  await history.verify();
});
