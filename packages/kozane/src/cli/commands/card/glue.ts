/** `kozane card glue` and `kozane card unglue`. */
import { runWorkspaceCommand } from "../../lib/workspace-command.js";
import { createServiceContext } from "../../../services/context.js";
import { shortId } from "../../lib/short-id.js";
import { getUiConfigForRoot } from "../../../db/internal/config.js";
import { glueCardsWithActions, unglueCardsWithActions } from "../../lib/card-glue-action.js";
import type { CardGlueOptions } from "./options.js";

export async function cardGlue(
  requestedIds: string[],
  options: CardGlueOptions = {},
): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const ui = getUiConfigForRoot(root);
    const { cardIds, allIds, result } = await glueCardsWithActions({
      db,
      context: createServiceContext(ui),
      cards: requestedIds,
      add: options.add,
      ...(options.alignList
        ? { layout: { defaultCardWidth: ui.defaultCardWidth, defaultFontSize: ui.defaultFontSize } }
        : {}),
    });
    console.log(`${cardIds.length} cards glued.`);
    if (options.add) console.log("  mode: additive");
    if (options.alignList) console.log("  layout: vertical list");
    console.log(`  glue: ${shortId(result.glueId, [result.glueId])}`);
    for (const cardId of cardIds) console.log(`  card: ${shortId(cardId, allIds)}`);
  });
}

export async function cardUnglue(requestedIds: string[]): Promise<void> {
  await runWorkspaceCommand(async ({ db, root }) => {
    const { allIds, cardIds } = await unglueCardsWithActions({
      db,
      context: createServiceContext(getUiConfigForRoot(root)),
      cards: requestedIds,
    });
    console.log(`${cardIds.length} ${cardIds.length === 1 ? "card" : "cards"} unglued.`);
    for (const cardId of cardIds) console.log(`  card: ${shortId(cardId, allIds)}`);
  });
}
