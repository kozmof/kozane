import { migrations } from "../generated/migrations.js";

/** Action contracts start at schema 49. Earlier enrolled epochs were unreleased. */
export const actionSchemaVersions: readonly number[] = Object.freeze(
  migrations.filter(({ idx }) => idx >= 49).map(({ idx }) => idx),
);
