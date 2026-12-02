/** Option shapes shared by the card subcommands. */
import { type CardSortKey } from "../../lib/card-sort.js";

export { GRID } from "../../lib/card-layout.js";

export type CardOptions = {
  namespace?: string;
  partition?: string;
  taskspace?: string;
  sort?: CardSortKey;
  reverse?: boolean;
};

export type CardAddOptions = Omit<CardOptions, "taskspace"> & {
  scope?: string;
  layer?: string;
  x?: number;
  y?: number;
};

export type CardSquashOptions = CardAddOptions & { pattern?: string };

export type CardShowOptions = { times?: boolean };

export type CardGlueOptions = { add?: boolean; alignList?: boolean };

export type CardMoveOptions = { x?: number | string; y?: number | string };
