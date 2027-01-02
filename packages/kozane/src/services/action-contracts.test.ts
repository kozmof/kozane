import { expect, expectTypeOf, it } from "vitest";
import { actionContracts, type ActionInputs } from "../../../core/src/actions/contracts.js";

import { operationKinds } from "../../../client/src/client/operation-kinds.js";

it("declares every classified client write and excludes classified reads", () => {
  for (const [resource, methods] of Object.entries(operationKinds)) {
    for (const [method, classification] of Object.entries(methods)) {
      const kind = `${resource}.${method}`;
      expect(Object.hasOwn(actionContracts, kind)).toBe(classification === "write");
    }
  }
});

it("keeps only filesystem work local-only in version 1", () => {
  for (const [kind, eligibility] of Object.entries(actionContracts)) {
    expect(eligibility).toBe(
      [
        "taskspaces.createFile",
        "taskspaces.saveFile",
        "taskspaces.createDirectory",
        "taskspaces.renameEntry",
        "taskspaces.removeEntry",
      ].includes(kind)
        ? "local-only"
        : "syncable",
    );
  }
});

it("requires full routing and target arguments in typed invocation envelopes", () => {
  expectTypeOf<ActionInputs["cards.update"]["args"]>().toEqualTypeOf<
    { namespaceId: string } & Record<"cardId", string>
  >();
  expectTypeOf<ActionInputs["scopes.updateArea"]["args"]>().toEqualTypeOf<
    { namespaceId: string } & Record<"scopeId" | "areaId", string>
  >();
  expectTypeOf<ActionInputs["taskspaces.removeEntry"]["args"]>().toMatchTypeOf<{
    namespaceId: string;
    taskspaceId: string;
    path: string;
  }>();
});
