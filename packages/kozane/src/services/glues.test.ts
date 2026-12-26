import { expect, it } from "vitest";
import { createTestDB } from "../test-utils/db.js";
import { bindCapturedServiceFixture } from "../test-utils/service-action-capture.js";
import { createNamespace } from "../db/api/namespace.js";
import { getDefaultPartition } from "../db/api/partition.js";
import { getGlueRelsByNamespace } from "../db/api/glue.js";
import { createServiceContext } from "./context.js";
import { seedCard } from "../test-utils/card-fixture.js";

it("rolls back glue creation when composed alignment fails", async () => {
  const db = await createTestDB();
  const context = createServiceContext();
  const namespaceId = await createNamespace({ db, name: "Glue rollback" });
  const partition = await getDefaultPartition({ db, namespaceId });
  const cards: Awaited<ReturnType<typeof seedCard>>[] = [];
  for (const content of ["one", "two"])
    cards.push(await seedCard(db, context, namespaceId, { partitionId: partition!.id, content }));
  const history = bindCapturedServiceFixture(db);
  await expect(
    history.compose(context, {}, async (actions) => {
      await actions.dispatch(["glue"], "glues.create", {
        args: { namespaceId },
        body: { cardIds: cards.map((card) => card.id) },
      });
      await actions.dispatch(["alignment"], "cards.updatePositions", {
        args: { namespaceId },
        body: { positions: [{ cardId: "missing", posX: 0, posY: 0 }] },
      });
    }),
  ).rejects.toThrow("Some cards do not belong to this namespace");
  expect(await getGlueRelsByNamespace({ db, namespaceId })).toEqual([]);
  expect(history.groups).toEqual([]);
  await history.verify();
});
