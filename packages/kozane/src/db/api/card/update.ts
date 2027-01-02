import { records } from "@kozane/core/database";
export const updateCard: typeof records.cardUpdate.updateCard = records.cardUpdate.updateCard;
export const updateNamespaceCardPositions: typeof records.cardUpdate.updateNamespaceCardPositions =
  records.cardUpdate.updateNamespaceCardPositions;
export const reassignCardsToPartition: typeof records.cardUpdate.reassignCardsToPartition =
  records.cardUpdate.reassignCardsToPartition;
export type CardPositionUpdate = records.cardUpdate.CardPositionUpdate;
export type ReassignPartitionResult = records.cardUpdate.ReassignPartitionResult;
