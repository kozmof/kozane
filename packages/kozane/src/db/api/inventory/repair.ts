import { records } from "@kozane/core/database";
export const findInventoryConflicts: typeof records.inventoryRepair.findInventoryConflicts =
  records.inventoryRepair.findInventoryConflicts;
export type InventoryRepair = records.inventoryRepair.InventoryRepair;
export type InventoryConflicts = records.inventoryRepair.InventoryConflicts;
