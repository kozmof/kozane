import { records } from "@kozane/core/database";
export const getAllInventories: typeof records.inventory.getAllInventories =
  records.inventory.getAllInventories;
export const getInventoryCards: typeof records.inventory.getInventoryCards =
  records.inventory.getInventoryCards;
export const getInventoryCardCounts: typeof records.inventory.getInventoryCardCounts =
  records.inventory.getInventoryCardCounts;
export const addInventory: typeof records.inventory.addInventory = records.inventory.addInventory;
export const updateInventory: typeof records.inventory.updateInventory =
  records.inventory.updateInventory;
export const deleteInventory: typeof records.inventory.deleteInventory =
  records.inventory.deleteInventory;
export type StoredCard = records.inventory.StoredCard;
export const findInventoryConflicts: typeof records.inventory.findInventoryConflicts =
  records.inventory.findInventoryConflicts;
export type InventoryRepair = records.inventory.InventoryRepair;
export type InventoryConflicts = records.inventory.InventoryConflicts;
export const stowCards: typeof records.inventory.stowCards = records.inventory.stowCards;
export const takeCards: typeof records.inventory.takeCards = records.inventory.takeCards;
export type Refit = records.inventory.Refit;
export type RefitResult = records.inventory.RefitResult;
export type StowResult = records.inventory.StowResult;
export type TakeResult = records.inventory.TakeResult;
