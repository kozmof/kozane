import { expect, it, vi } from "vitest";
import { NamespaceState } from "../../../../../../client/src/board/namespace-state.svelte.js";
import { HttpClient } from "../../../../../../client/src/client/http-client.js";
import { createClientCardActions } from "../../../../../../client/src/board/lib/actions/client-card-actions.js";
import { data } from "../../page.fixtures.js";
const capabilities = {
  writable: true,
  persistent: true,
  taskspaces: true,
  externalWrites: false,
  auth: false,
};
it("keeps mutation activity open and restores optimistic deletion after client rejection", async () => {
  const state = new NamespaceState();
  state.resetFromData(data);
  const original = state.cards[0];
  let finish!: (response: Response) => void;
  const fetcher = vi.fn().mockImplementation(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  const actions = createClientCardActions(state, new HttpClient({ fetcher, capabilities }));
  const pending = actions.handleDeleteSelected([original.id]);
  expect(state.mutations.idle).toBe(false);
  expect(state.cards.some((card) => card.id === original.id)).toBe(false);
  finish(
    new Response('{"message":"rejected"}', {
      status: 409,
      headers: { "content-type": "application/json" },
    }),
  );
  await pending;
  expect(state.mutations.idle).toBe(true);
  expect(state.cards.some((card) => card.id === original.id)).toBe(true);
  expect(state.lastError).toBe("Failed to delete cards");
});
/** Actions over two unglued cards, with requests answered by hand. */
function waiting() {
  const state = new NamespaceState();
  state.resetFromData(data);
  const answers: ((response: Response) => void)[] = [];
  const fetcher = vi
    .fn()
    .mockImplementation(() => new Promise<Response>((resolve) => void answers.push(resolve)));
  const actions = createClientCardActions(state, new HttpClient({ fetcher, capabilities }));
  const ids = state.cards.map((card) => card.id);
  const sent = () => vi.waitFor(() => expect(answers.length).toBeGreaterThan(0));
  const answer = async (body: unknown, status = 200) => {
    await sent();
    answers.shift()!(Response.json(body, { status }));
  };
  const groups = () => state.cards.map((card) => card.glueId);
  return { state, actions, ids, answer, groups };
}
it("shows glue at once and takes the group's name from the server", async () => {
  const { state, actions, ids, answer, groups } = waiting();
  const gluing = actions.handleGlueSelected(ids);
  expect(groups()[0]).not.toBeNull();
  expect(groups()[0]).toBe(groups()[1]);
  expect(state.glueRels.map((rel) => rel.cardId)).toEqual(ids);
  await answer({ glueId: "joined", clearedCardIds: [] });
  await gluing;
  expect(groups()).toEqual(["joined", "joined"]);
  expect(state.glueRels).toEqual(ids.map((cardId) => ({ glueId: "joined", cardId })));
});
it("undoes glue and unglue that the server refuses", async () => {
  const { state, actions, ids, answer, groups } = waiting();
  const gluing = actions.handleGlueSelected(ids);
  await answer({ message: "no" }, 409);
  await gluing;
  expect(groups()).toEqual([null, null]);
  expect(state.glueRels).toEqual([]);
  state.cards = state.cards.map((card) => ({ ...card, glueId: "g" }));
  state.glueRels = ids.map((cardId) => ({ glueId: "g", cardId }));
  const ungluing = actions.handleUnglueOne(ids[0]);
  // The other member is alone in the group, so it leaves the group too.
  expect(groups()).toEqual([null, null]);
  expect(state.glueRels).toEqual([]);
  await answer({ message: "no" }, 409);
  await ungluing;
  expect(groups()).toEqual(["g", "g"]);
  expect(state.lastError).toBe("Failed to unglue card");
});
it("restacks at once, then follows the server or returns to the old order", async () => {
  const { state, actions, ids, answer } = waiting();
  const order = () => state.cards.map((card) => card.zIndex);
  const raising = actions.handleStackOrderChange([ids[0]], "front");
  expect(order()).toEqual([1, 0]);
  await answer({ ok: true, stacking: [{ cardId: ids[0], zIndex: 3 }] });
  await raising;
  expect(order()).toEqual([3, 0]);
  const lowering = actions.handleStackOrderChange([ids[0]], "back");
  expect(order()).toEqual([-1, 0]);
  await answer({ message: "Busy" }, 409);
  await lowering;
  expect(order()).toEqual([3, 0]);
  expect(state.lastError).toBe("Busy");
});
it.each([
  ["accepted", { glueId: "joined", clearedCardIds: [] }, 200, "joined"],
  ["refused", { message: "no" }, 409, null],
] as const)(
  "returns a card to its group when glue is %s during a deletion that fails",
  async (_name, body, status, glueId) => {
    const { state, actions, ids, answer, groups } = waiting();
    const gluing = actions.handleGlueSelected(ids);
    const deleting = actions.handleDeleteSelected([ids[0]]);
    await answer(body, status);
    await gluing;
    await answer({ message: "no" }, 409);
    await deleting;
    expect(groups()).toEqual([glueId, glueId]);
    expect(state.glueRels.map((rel) => [rel.cardId, rel.glueId]).sort()).toEqual(
      glueId === null ? [] : ids.map((id) => [id, glueId]),
    );
  },
);
it("ignores results that arrive after the board was reset", async () => {
  const { state, actions, ids, answer, groups } = waiting();
  const gluing = actions.handleGlueSelected(ids);
  const deleting = actions.handleDeleteSelected([ids[0]]);
  state.resetFromData(data);
  await answer({ glueId: "joined", clearedCardIds: [] });
  await answer({ message: "no" }, 409);
  await Promise.all([gluing, deleting]);
  expect(groups()).toEqual([null, null]);
  expect(state.cards.map((card) => card.id)).toEqual(ids);
  expect(state.lastError).toBeNull();
  expect(state.mutations.idle).toBe(true);
});
it("applies successful glue results through typed client operations", async () => {
  const state = new NamespaceState();
  state.resetFromData(data);
  const ids = state.cards.slice(0, 2).map((card) => card.id);
  const fetcher = vi
    .fn()
    .mockImplementation(async () => new Response('{"glueId":"joined","clearedCardIds":[]}'));
  const actions = createClientCardActions(state, new HttpClient({ fetcher, capabilities }));
  await actions.handleGlueSelected(ids);
  expect(
    state.cards.filter((card) => ids.includes(card.id)).every((card) => card.glueId === "joined"),
  ).toBe(true);
  expect(state.mutations.idle).toBe(true);
});
