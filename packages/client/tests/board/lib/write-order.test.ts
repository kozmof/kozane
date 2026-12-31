import { expect, it, vi } from "vitest";
import { bindViewWrites } from "../../../src/board/lib/view-writes.js";
import { WriteOrder } from "../../../src/board/lib/write-order.js";
import { HttpClient } from "../../../src/client/http-client.js";

/** Let every settled promise run its reactions. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

function held() {
  const requests: { path: string; body: string; answer: (response: Response) => void }[] = [];
  const fetcher = vi.fn<typeof fetch>().mockImplementation(
    (input, init) =>
      new Promise((answer) => {
        requests.push({
          path: input instanceof Request ? input.url : String(input),
          body: String(init?.body ?? ""),
          answer,
        });
      }),
  );
  const capabilities = {
    writable: true,
    persistent: true,
    taskspaces: false,
    externalWrites: false,
    auth: false,
  };
  let ready = true;
  const view = bindViewWrites(new HttpClient({ capabilities, fetcher }), () => ready);
  return { requests, view, pause: () => (ready = false) };
}
const ok = () => Response.json({ ok: true, stacking: [], content: "stored" });
const refused = () => Response.json({ message: "Refused" }, { status: 400 });

it("sends the first write at once and later writes to that card in order", async () => {
  const { requests, view } = held();
  const first = view.cards.update("n", "a", { content: "one" });
  const second = view.cards.setPartition("n", { cardIds: ["a", "b"], partitionId: "p" });
  const third = view.cards.update("n", "b", { content: "three" });
  const other = view.cards.update("n", "c", { content: "other" });
  await settle();
  expect(requests).toHaveLength(2);
  expect(requests[0].body).toContain("one");
  expect(requests[1].body).toContain("other");
  requests[0].answer(ok());
  await first;
  await settle();
  expect(requests).toHaveLength(3);
  requests[2].answer(ok());
  await second;
  await settle();
  expect(requests[3].body).toContain("three");
  requests[3].answer(ok());
  requests[1].answer(ok());
  await Promise.all([third, other]);
});

it("continues after a failed write", async () => {
  const { requests, view } = held();
  const first = view.cards.update("n", "a", { content: "one" });
  const second = view.cards.update("n", "a", { content: "two" });
  await settle();
  requests[0].answer(refused());
  await expect(first).rejects.toMatchObject({ message: "Refused" });
  await settle();
  requests[1].answer(ok());
  await expect(second).resolves.toMatchObject({ ok: true });
});

it("keeps new cards and stacking changes in one order", async () => {
  const { requests, view } = held();
  const card = { partitionId: "p", posX: 0, posY: 0 };
  void view.cards.create("n", { ...card, content: "first" }).catch(() => {});
  void view.cards.create("n", { ...card, content: "second" }).catch(() => {});
  void view.cards.setStacking("n", { cardIds: ["a"], direction: "front" }).catch(() => {});
  for (const expected of ["first", "second", "front"]) {
    await settle();
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toContain(expected);
    requests.shift()!.answer(refused());
  }
});

it("checks readiness when a waiting write is finally sent", async () => {
  const { requests, view, pause } = held();
  const first = view.cards.update("n", "a", { content: "one" });
  const second = view.cards.update("n", "a", { content: "two" });
  await settle();
  pause();
  requests[0].answer(ok());
  await first;
  await expect(second).rejects.toMatchObject({ code: "unavailable" });
  expect(requests).toHaveLength(1);
});

it("forgets settled writes, so the next one is sent at once", async () => {
  const order = new WriteOrder();
  await order.run(["a"], async () => "done");
  await settle();
  const send = vi.fn(async () => "again");
  void order.run(["a"], send);
  expect(send).toHaveBeenCalledOnce();
});
