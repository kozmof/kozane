/** Nominal handle bridge for private algorithm checks. Kernel admission is unchanged. */
import type { Tx } from "../db/tx.js";
import type { Tx as SourceTx } from "../../../core/src/database.js";
import {
  updateCardInTx as update,
  reassignPartitionCards as reassign,
} from "../../../core/src/api/internal/card/update.js";
import { refitStoredCardInTx as refit } from "../../../core/src/api/internal/inventory/stow.js";
import { deleteNamespaceInTx as removeNamespace } from "../../../core/src/api/internal/namespace.js";

type Handle<T> = T extends SourceTx
  ? Tx
  : T extends { db: SourceTx }
    ? Omit<T, "db"> & { db: Tx }
    : T;
type Fixture<F> = F extends (...args: infer A) => infer R
  ? (...args: { [K in keyof A]: Handle<A[K]> }) => R
  : never;
function bridge<F>(kernel: F): Fixture<F> {
  return kernel as unknown as Fixture<F>;
}
export const updateCardInTx = bridge(update);
export const reassignPartitionCards = bridge(reassign);
export const refitStoredCardInTx = bridge(refit);
export const deleteNamespaceInTx = bridge(removeNamespace);
