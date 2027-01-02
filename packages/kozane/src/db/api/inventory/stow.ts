import { records } from "@kozane/core/database";
export const stowCards: typeof records.inventoryStow.stowCards = records.inventoryStow.stowCards;
export const takeCards: typeof records.inventoryStow.takeCards = records.inventoryStow.takeCards;
export type Refit = records.inventoryStow.Refit;
export type RefitResult = records.inventoryStow.RefitResult;
export type StowResult = records.inventoryStow.StowResult;
export type TakeResult = records.inventoryStow.TakeResult;
