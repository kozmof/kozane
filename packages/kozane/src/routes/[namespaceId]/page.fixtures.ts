import { DEFAULT_UI_CONFIG } from "$lib/ui-config";
import type { StaticClientData } from "@kozane/client";

/** Board data shared by the namespace page tests. */
export const data = {
  clientCapabilities: {
    writable: true,
    persistent: true,
    taskspaces: true,
    externalWrites: true,
    auth: false,
  },
  namespace: { id: "namespace-1", name: "Namespace", isDefault: true },
  partitions: [
    { id: "b1", namespaceId: "namespace-1", name: "General", isDefault: true },
    { id: "b2", namespaceId: "namespace-1", name: "Research", isDefault: false },
  ],
  layers: [
    { id: "l1", namespaceId: "namespace-1", name: "Base", position: 0, isDefault: true },
    { id: "l2", namespaceId: "namespace-1", name: "Draft", position: 1, isDefault: false },
  ],
  cards: [
    {
      id: "card-1",
      partitionId: "b1",
      layerId: "l1",
      content: "Alpha",
      posX: 24,
      posY: 48,
      zIndex: 0,
      glueId: null,
      taskspaceId: null,
      inventory: null,
      width: null,
    },
    {
      id: "card-2",
      partitionId: "b1",
      layerId: "l1",
      content: "Beta",
      posX: 96,
      posY: 48,
      zIndex: 0,
      glueId: null,
      taskspaceId: null,
      inventory: null,
      width: null,
    },
  ],
  // Place fixtures around the stubbed view centre at (1400, 1000).
  warps: [
    { id: "warp-1", namespaceId: "namespace-1", posX: 1800, posY: 1000 },
    { id: "warp-2", namespaceId: "namespace-1", posX: 2400, posY: 1000 },
    { id: "warp-3", namespaceId: "namespace-1", posX: 1400, posY: 1600 },
  ],
  inventories: [],
  scopes: [{ id: "scope-1", name: "Now" }],
  scopeRels: [],
  scopeAreas: [],
  glueRels: [],
  taskspaces: [],
  otherNamespaces: [],
  uiConfig: {
    // Start with defaults for newly added settings, then override these values to verify the
    // page reads configuration instead of hardcoding defaults.
    ...DEFAULT_UI_CONFIG,
    defaultFontSize: 11.5,
    defaultFontFamily: "monospace",
    defaultCardWidth: 210,
    newCardPlacement: "grid" as const,
    defaultZoom: 1,
    zoomStep: 0.05,
    leftPanelWidth: 216,
    defaultShowFooter: true,
    defaultShowSidePanel: true,
    defaultShowWarps: true,
    warpMarkerSize: 14,
    toggleFootersShortcut: "x",
    togglePanelsShortcut: "y",
    focusCardInputShortcut: "z",
    clearSelectionShortcut: "Escape",
    copyCardIdShortcut: "c",
    bringCardToFrontShortcut: "]",
    sendCardToBackShortcut: "[",
    glueCardsShortcut: "g",
    unglueCardShortcut: "u",
    moveCardsShortcut: "m",
    resizeCardShortcut: "r",
    squashCardShortcut: "s",
    deleteCardsShortcut: "Delete",
    openFilePaletteShortcut: "e",
    openFileBrowserShortcut: "o",
    setWarpShortcut: "w",
    toggleWarpsShortcut: "W",
    removeWarpShortcut: "q",
    canvasWidth: 2800,
    canvasHeight: 2000,
  },
  // What the other namespaces contribute to the warp palette.
  warpDirectory: [
    {
      id: "warp-9",
      namespaceId: "namespace-2",
      namespaceName: "Research",
      label: 1,
      posX: 600,
      posY: 400,
      hint: "Umesao 1969",
      isCurrent: false,
    },
  ],
  readonly: false,
};

/** Build the explicit embedded metadata supplied by static page loaders. */
export function staticPage<
  T extends {
    namespace: typeof data.namespace;
    otherNamespaces: (typeof data.namespace)[];
    warpDirectory?: NonNullable<StaticClientData["warpDirectories"]>[string];
    taskspaceFiles?: StaticClientData["files"];
  },
>(snapshot: T) {
  return {
    ...snapshot,
    readonly: true,
    staticClientData: {
      namespaces: [snapshot.namespace, ...snapshot.otherNamespaces],
      snapshots: [snapshot],
      files: snapshot.taskspaceFiles,
      warpDirectories: { [snapshot.namespace.id]: snapshot.warpDirectory ?? [] },
    },
  };
}
