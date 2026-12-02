/** Copy dense card reference arrays without reading accessor-backed entries or extra fields. */
export function ownCardReferences(input: unknown, message = "Invalid card references"): string[] {
  if (!Array.isArray(input)) throw Error(message);
  const fields = Object.getOwnPropertyDescriptors(input as object),
    length = fields.length.value;
  if (
    typeof length !== "number" ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    length > 100_000 ||
    Reflect.ownKeys(fields).length !== length + 1
  )
    throw Error(message);
  const cards: string[] = [];
  for (let index = 0; index < length; index++) {
    const field = fields[index];
    if (!field || !("value" in field) || typeof field.value !== "string") throw Error(message);
    cards.push(field.value);
  }
  return cards;
}
