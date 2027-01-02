import { records } from "@kozane/core/database";
export const newCardStamps: typeof records.cardCreate.newCardStamps =
  records.cardCreate.newCardStamps;
export const addCard: typeof records.cardCreate.addCard = records.cardCreate.addCard;
export const addCards: typeof records.cardCreate.addCards = records.cardCreate.addCards;
export type AddedCard = records.cardCreate.AddedCard;
