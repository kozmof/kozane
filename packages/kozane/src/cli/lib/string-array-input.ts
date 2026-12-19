/** Copy dense string arrays without invoking entry accessors or retaining extra fields. */
export function ownStringArray(input: unknown, message: string): string[] {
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
  const result: string[] = [];
  for (let index = 0; index < length; index++) {
    const field = fields[index];
    if (!field || !("value" in field) || typeof field.value !== "string") throw Error(message);
    result.push(field.value);
  }
  return result;
}
