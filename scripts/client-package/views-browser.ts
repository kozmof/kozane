import "@kozane/client/styles.css";
import { hydrate, mount, tick } from "svelte";
import { BoardView, TagsView, MapView } from "@kozane/client/ui";
import { createViewFixture } from "./view-fixture.js";
const count = Number(new URLSearchParams(location.search).get("benchmarkCards"));
const benchmark = [1000, 5000, 10000].includes(count);
const fixture = createViewFixture(
  {
    beforeNavigate: () => {},
    navigate: async (url) => {
      document.body.dataset.navigation = String(url);
    },
    replace: (url) => {
      document.body.dataset.navigation = url;
    },
  },
  benchmark ? count : 1,
);
const target = document.getElementById("packed-view")!;
switch (document.body.dataset.view) {
  case "board":
    if (benchmark) {
      target.replaceChildren();
      mount(BoardView, { target, props: fixture.board });
    } else hydrate(BoardView, { target, props: fixture.board });
    break;
  case "tags":
    hydrate(TagsView, { target, props: fixture.tags });
    break;
  case "map":
    hydrate(MapView, { target, props: fixture.map });
    break;
  default:
    throw new Error("Unknown packed view");
}
await tick();
document.body.dataset.packagedClient = "ready";
