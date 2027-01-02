<script lang="ts">
  import type { KozaneClient } from "../../client/contract.js";
  import { css } from "../../styles/css.js";
  import CardComposer from "./CardComposer.svelte";
  import type { CardWithGlue, PartitionWithColor, GlueRel, Layer } from "@kozane/core";
  import type { UiConfig } from "../../ui-config.js";
  import type { UnsavedCards } from "../lib/unsaved-cards.svelte.js";

  interface Props {
    /** The namespace the board shows. Failed cards are only put back in their own. */
    namespaceId: string;
    /** Failed cards that are not in the composer. Owned outside it, so they outlive it. */
    unsaved: UnsavedCards;
    editingCard: CardWithGlue | null;
    selectedCards: CardWithGlue[];
    selectionGlueRels: GlueRel[];
    primaryCard: CardWithGlue | null;
    partitions: PartitionWithColor[];
    defaultPartitionId: string;
    layers: Layer[];
    otherNamespaces: { id: string; name: string }[];
    onUploadImage?: KozaneClient["uploadImage"];
    /** Resolves to false when the save failed, so the text can go back to the composer. */
    onSubmit: (
      id: string | null,
      content: string,
      partitionId: string,
    ) => void | Promise<boolean>;
    /** Opens a card for editing again after its save failed. */
    onReopen?: (cardId: string) => void;
    /** Whether the card is still in this namespace. */
    hasCard?: (cardId: string) => boolean;
    onCancel: () => void;
    onPartitionChange?: (partitionId: string) => void;
    onSelectionPartitionChange?: (cardIds: string[], partitionId: string) => void;
    onGlueSelected?: (cardIds: string[]) => void;
    onUnglueSelected?: (cardIds: string[]) => void;
    onUnglueOne?: (cardId: string) => void;
    onDeleteSelected?: (cardIds: string[]) => void;
    onMoveToNamespace?: (cardIds: string[], targetNamespaceId: string) => void;
    onSelectionLayerChange?: (cardIds: string[], layerId: string) => void;
    onStackOrderChange?: (cardIds: string[], direction: "front" | "back") => void;
    onResizeToggle?: (cardId: string) => void;
    onSquashCard?: (cardId: string) => void;
    onOpenFileBrowser?: () => void;
    suspendShortcuts?: boolean;
    resizingCardId?: string | null;
    newCardTarget?: string | null;
    shortcuts: UiConfig;
  }

  let {
    namespaceId,
    unsaved,
    editingCard,
    selectedCards,
    selectionGlueRels,
    primaryCard,
    partitions,
    defaultPartitionId,
    layers,
    otherNamespaces,
    onUploadImage,
    onSubmit,
    onReopen,
    hasCard,
    onCancel,
    onPartitionChange,
    onSelectionPartitionChange,
    onGlueSelected,
    onUnglueSelected,
    onUnglueOne,
    onDeleteSelected,
    onMoveToNamespace,
    onSelectionLayerChange,
    onStackOrderChange,
    onResizeToggle,
    onSquashCard,
    onOpenFileBrowser,
    suspendShortcuts = false,
    resizingCardId = null,
    newCardTarget = null,
    shortcuts,
  }: Props = $props();

  let composerComponent: { focusInput: () => void } = $state()!;

  export function focusInput() {
    composerComponent?.focusInput();
  }
</script>

<div
  class={css({
    position: "absolute",
    bottom: "20px",
    left: "50%",
    transform: "translateX(-50%)",
    width: "540px",
    maxWidth: "calc(100% - 40px)",
    boxShadow: "0 0.5px 3px rgba(0,0,0,0.018)",
    zIndex: "50",
  })}
>
  <CardComposer
    bind:this={composerComponent}
    {namespaceId}
    {unsaved}
    {editingCard}
    {selectedCards}
    {selectionGlueRels}
    {primaryCard}
    {partitions}
    {defaultPartitionId}
    {layers}
    {otherNamespaces}
    {onUploadImage}
    {onSubmit}
    {onReopen}
    {hasCard}
    {onCancel}
    {onPartitionChange}
    {onSelectionPartitionChange}
    {onGlueSelected}
    {onUnglueSelected}
    {onUnglueOne}
    {onDeleteSelected}
    {onMoveToNamespace}
    {onSelectionLayerChange}
    {onStackOrderChange}
    {onResizeToggle}
    {onSquashCard}
    {onOpenFileBrowser}
    {suspendShortcuts}
    {resizingCardId}
    {newCardTarget}
    {shortcuts}
  />
</div>
