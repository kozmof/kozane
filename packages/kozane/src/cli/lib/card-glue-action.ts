/** Record resolved glue membership and optional concrete list positions as ordered children. */
import { eq } from "drizzle-orm";
import { ValidationError } from "@kozane/core";
import {
  composeActionsV3,
  defineCompositionReader,
  type ActionGroupResult,
  type CompositionPersistence,
} from "@kozane/core/actions";
import type { DB, ServiceContext } from "../../db/database.js";
import type { createInTx } from "../../services/glues.js";
import { glueRelTable, cardTable, partitionTable } from "../../db/schema.js";
import { clamp } from "../../lib/constants.js";
import { estimateCardHeight } from "../../lib/warp-list.js";
import { ownCardReferences } from "./card-reference-input.js";
import { resolveCardGroup, loadCards } from "./card-refs.js";
import { findById } from "./short-id.js";
import { runHostedCliAction, prepareCliReferenceAction } from "./reference-action.js";
import { GRID } from "./card-layout.js";

type Layout = { defaultCardWidth: number; defaultFontSize: number };
type Request = { operation: "glue" | "unglue"; cards: string[]; add: boolean };
type Targets = { allIds: string[]; cardIds: string[]; namespaceId: string };
type Options = {
  readonly db: DB;
  readonly context: ServiceContext;
  readonly cards: readonly string[];
};
type Glued = Awaited<ReturnType<typeof createInTx>>;

function protectCapture(
  persistence: CompositionPersistence,
  onFailure: () => void,
): CompositionPersistence {
  function protect<Args extends unknown[]>(hook: ((...args: Args) => Promise<void>) | undefined) {
    return (
      hook &&
      (async (...args: Args) => {
        try {
          await hook(...args);
        } catch (cause) {
          onFailure();
          throw cause;
        }
      })
    );
  }
  return {
    enter: protect(persistence.enter),
    leave: protect(persistence.leave),
    complete: protect(persistence.complete),
  };
}

function ownRequest(input: unknown): Request {
  const value = input as Request;
  if (!value || !["glue", "unglue"].includes(value.operation) || typeof value.add !== "boolean")
    throw Error("Invalid glue request");
  return { operation: value.operation, cards: ownCardReferences(value.cards), add: value.add };
}

function ownLayout(input: unknown): Layout | undefined {
  if (input === undefined) return undefined;
  if (!input || typeof input !== "object") throw Error("Invalid glue layout metrics");
  const { defaultCardWidth, defaultFontSize } = input as Layout;
  if (
    [defaultCardWidth, defaultFontSize].some(
      (value) => typeof value !== "number" || !Number.isFinite(value) || value <= 0,
    )
  )
    throw Error("Invalid glue layout metrics");
  return { defaultCardWidth, defaultFontSize };
}

const readers = {
  glueTargets: defineCompositionReader({
    prepare: ownRequest,
    async read(db, request: Request): Promise<Targets> {
      const {
        index,
        allIds,
        cardIds: requested,
        namespaceId,
      } = await resolveCardGroup(db, request.cards);
      if (
        request.operation === "glue" &&
        requested.some((id) => findById(index, id, "Card").namespaceId !== namespaceId)
      )
        throw Error("Cards must belong to the same namespace.");
      if (request.operation !== "glue" || !request.add)
        return { allIds, cardIds: requested, namespaceId };
      const rels = await db
        .select({ cardId: glueRelTable.cardId, glueId: glueRelTable.glueId })
        .from(glueRelTable)
        .innerJoin(cardTable, eq(cardTable.id, glueRelTable.cardId))
        .innerJoin(partitionTable, eq(partitionTable.id, cardTable.partitionId))
        .where(eq(partitionTable.namespaceId, namespaceId));
      const glueByCard = new Map(rels.map((rel) => [rel.cardId, rel.glueId]));
      const members = new Map<string, string[]>();
      // Preserve the workspace index order used by the CLI to choose anchors and print members.
      for (const card of index) {
        const id = glueByCard.get(card.id);
        if (id) members.set(id, [...(members.get(id) ?? []), card.id]);
      }
      const cardIds = [
        ...new Set(
          requested.flatMap((cardId) => {
            const id = glueByCard.get(cardId);
            return id ? (members.get(id) ?? [cardId]) : [cardId];
          }),
        ),
      ];
      return { allIds, cardIds, namespaceId };
    },
  }),
  listPositions: defineCompositionReader({
    prepare(input: unknown) {
      const value = input as {
        cards: string[];
        layout: Layout;
        canvasWidth: number;
        canvasHeight: number;
      };
      if (
        !value ||
        [value.canvasWidth, value.canvasHeight].some(
          (bound) => typeof bound !== "number" || !Number.isFinite(bound) || bound <= 0,
        )
      )
        throw Error("Invalid glue layout bounds");
      const layout = ownLayout(value.layout);
      if (!layout) throw Error("Glue layout metrics are required");
      return {
        cards: ownCardReferences(value.cards),
        layout,
        canvasWidth: value.canvasWidth,
        canvasHeight: value.canvasHeight,
      };
    },
    async read(db, request) {
      const detailed = await loadCards(db, request.cards),
        byId = new Map(detailed.map((card) => [card.id, card]));
      const anchor = findById(detailed, request.cards[0], "Card");
      let nextY = anchor.posY;
      return request.cards.map((cardId) => {
        const card = byId.get(cardId);
        if (!card) throw Error(`Card not found: ${cardId}`);
        const position = {
          posX: Math.round(clamp(anchor.posX, 0, request.canvasWidth)),
          posY: Math.round(clamp(nextY, 0, request.canvasHeight)),
        };
        nextY =
          Math.ceil(
            (position.posY +
              estimateCardHeight(card.content, {
                cardWidth: card.width ?? request.layout.defaultCardWidth,
                fontSize: request.layout.defaultFontSize,
              }) +
              GRID) /
              GRID,
          ) * GRID;
        return { cardId, ...position };
      });
    },
  }),
};

export async function glueCardsWithActions(
  options: Options & {
    readonly add?: boolean;
    readonly layout?: Layout;
  },
): Promise<Targets & { readonly result: Glued; readonly group: ActionGroupResult }> {
  const { db, context, add = false, layout: requestedLayout } = options;
  const request = ownRequest({ operation: "glue", cards: options.cards, add });
  const layout = ownLayout(requestedLayout);
  const runtime = prepareCliReferenceAction(context);
  let resolved: Targets | undefined,
    result: Glued | undefined,
    dispatchedError: ValidationError | undefined;
  let captureFailed = false;
  const group = await runHostedCliAction(db, runtime, (persistence) =>
    composeActionsV3({
      db,
      ...runtime,
      ...protectCapture(persistence, () => {
        captureFailed = true;
      }),
      readers,
      operation: async (actions) => {
        resolved = await actions.read("glueTargets", request);
        try {
          result = (await actions.dispatch(["glue"], "glues.create", {
            args: { namespaceId: resolved.namespaceId },
            body: { cardIds: resolved.cardIds },
          })) as Glued;
        } catch (error) {
          if (error instanceof ValidationError) dispatchedError = error;
          throw error;
        }
        if (layout) {
          const positions = await actions.read("listPositions", {
            cards: resolved.cardIds,
            layout,
            canvasWidth: runtime.value.canvasWidth,
            canvasHeight: runtime.value.canvasHeight,
          });
          await actions.dispatch(["align"], "cards.updatePositions", {
            args: { namespaceId: resolved.namespaceId },
            body: { positions },
          });
        }
      },
    }),
  ).catch((error: unknown) => {
    if (!captureFailed && dispatchedError && error === dispatchedError)
      throw Error(
        dispatchedError.message === "Stored cards cannot be glued"
          ? "Stored cards cannot be glued. Take them out of their inventory first."
          : "Cards must belong to the same namespace.",
        { cause: error },
      );
    throw error;
  });
  return { ...resolved!, result: result!, group };
}

export async function unglueCardsWithActions(
  options: Options,
): Promise<Targets & { readonly group: ActionGroupResult }> {
  const { db, context } = options;
  const request = ownRequest({ operation: "unglue", cards: options.cards, add: false });
  const runtime = prepareCliReferenceAction(context);
  let resolved: Targets | undefined, dispatchedError: ValidationError | undefined;
  let captureFailed = false;
  const group = await runHostedCliAction(db, runtime, (persistence) =>
    composeActionsV3({
      db,
      ...runtime,
      ...protectCapture(persistence, () => {
        captureFailed = true;
      }),
      readers,
      operation: async (actions) => {
        resolved = await actions.read("glueTargets", request);
        try {
          await actions.dispatch(["unglue"], "glues.remove", {
            args: { namespaceId: resolved.namespaceId },
            body: { cardIds: resolved.cardIds },
          });
        } catch (error) {
          if (error instanceof ValidationError) dispatchedError = error;
          throw error;
        }
      },
    }),
  ).catch((error: unknown) => {
    if (!captureFailed && dispatchedError && error === dispatchedError)
      throw Error("Cards must belong to the same namespace.", { cause: error });
    throw error;
  });
  return { ...resolved!, group };
}
