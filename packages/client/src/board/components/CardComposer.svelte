<script lang="ts">
  import type { KozaneClient } from "../../client/contract.js";
  import { onDestroy, untrack, tick } from "svelte";
  import { imageReference } from "../../images.js";
  import CardTypeDropdown from "./CardTypeDropdown.svelte";
  import PartitionDropdown from "./PartitionDropdown.svelte";
  import LayerDropdown from "./LayerDropdown.svelte";
  import SelectionActions from "./SelectionActions.svelte";
  import { css } from "../../styles/css.js";
  import type { CardWithGlue, PartitionWithColor, GlueRel, Layer } from "@kozane/core";
  import { DEFAULT_UI_CONFIG, type UiConfig } from "../../ui-config.js";
  import { splitCardContent } from "@kozane/core";
  import { orderLayers } from "../lib/namespace-page.js";
  import type { UnsavedCard, UnsavedCards } from "../lib/unsaved-cards.svelte.js";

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
    /** Shows or hides the card's resize handle. The drag itself belongs to the canvas. */
    onResizeToggle?: (cardId: string) => void;
    /** Replaces the card with one card per segment of its text. */
    onSquashCard?: (cardId: string) => void;
    /** Opens the file palette on the selection. Absent where there is nothing to open. */
    onOpenFileBrowser?: () => void;
    /**
     * Suspend composer shortcuts while an overlay owns the keyboard, including when focus is
     * outside the overlay's input.
     */
    suspendShortcuts?: boolean;
    /** Card ID whose resize handle is visible, used to show the button's toggle state. */
    resizingCardId?: string | null;
    /** Where a new card goes when it is not the canvas, shown as the input's placeholder. */
    newCardTarget?: string | null;
    shortcuts?: UiConfig;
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
    hasCard = () => true,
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
    onOpenFileBrowser,
    suspendShortcuts = false,
    onSquashCard,
    resizingCardId = null,
    newCardTarget = null,
    shortcuts = DEFAULT_UI_CONFIG,
  }: Props = $props();

  // Preview the server's split result so the button can explain when a card cannot be split.
  // The server also refuses a stored card.
  const squashableCard = $derived(
    selectedCards.length === 1 &&
      selectedCards[0].inventory === null &&
      splitCardContent(selectedCards[0].content).length > 1
      ? selectedCards[0]
      : null,
  );

  let showNamespacePicker = $state(false);
  // Topmost first, to read the way the layer control and the canvas stack.
  const layerChoices = $derived(orderLayers(layers).reverse());
  // Show a current layer only when every selected card shares it.
  const selectionLayerId = $derived(
    selectedCards.length > 0 && selectedCards.every((c) => c.layerId === selectedCards[0].layerId)
      ? selectedCards[0].layerId
      : null,
  );
  let copyStatus: "idle" | "copied" | "error" = $state("idle");
  let copyResetTimer: ReturnType<typeof setTimeout> | undefined;

  async function copySelectedCardId() {
    const card = selectedCards.length === 1 ? selectedCards[0] : null;
    if (!card) return;
    try {
      await navigator.clipboard.writeText(card.id);
      copyStatus = "copied";
    } catch {
      copyStatus = "error";
    }
    clearTimeout(copyResetTimer);
    copyResetTimer = setTimeout(() => (copyStatus = "idle"), 1500);
  }

  let destroyed = false;
  onDestroy(() => {
    clearTimeout(copyResetTimer);
    destroyed = true;
    setAsideReturnedText();
  });

  const MAX_TEXTAREA_LINES = 12;

  const composerPartitionId = () =>
    editingCard?.partitionId ?? primaryCard?.partitionId ?? selectedCards[0]?.partitionId ?? defaultPartitionId;

  let cardType = $state('text');
  let imageError = $state('');
  let uploading = $state(false);
  let imageInput: HTMLInputElement = $state()!;
  async function uploadImage(file: File | undefined) {
    if (!file || uploading) return;
    const target = {
      namespaceId,
      cardId: editingCard?.id ?? null,
      partitionId,
      kind: "image" as const,
    };
    let reference: string;
    uploading = true;
    imageError = '';
    try {
      if (!onUploadImage) throw new Error("Image uploads are unavailable");
      reference = imageReference((await onUploadImage(file)).url);
      if (imageInput) imageInput.value = '';
    } catch (err) {
      imageError = err instanceof Error ? err.message : 'Image upload failed';
      return;
    } finally { uploading = false; }
    await saveImage({ ...target, content: reference });
  }

  /** Never write to `content` here. The composer may already hold the text of another card. */
  async function saveImage(image: UnsavedCard) {
    imageError = '';
    let saved: boolean | void = false;
    // The board saves into the namespace it shows, which may have changed during the upload.
    if (isShowing(image.namespaceId)) {
      try {
        saved = await onSubmit(image.cardId, image.content, image.partitionId);
      } catch (err) { imageError = err instanceof Error ? err.message : 'Could not save the card'; }
    }
    if (saved !== false) return;
    store.add(image);
  }

  /** Save an image again, in place of a partition or an edited card that no longer exists. */
  async function saveImageAgain(image: UnsavedCard) {
    store.remove(image);
    await saveImage({
      ...image,
      cardId: image.cardId !== null && hasCard(image.cardId) ? image.cardId : null,
      partitionId: hasPartition(image.partitionId) ? image.partitionId : partitionId,
    });
  }
  let content = $state(untrack(() => editingCard?.content ?? ""));
  let partitionId = $state(untrack(composerPartitionId));
  let createPartitionId = $state(untrack(() => defaultPartitionId));
  let textareaEl: HTMLTextAreaElement = $state()!;
  let suppressNextAutoFocus = false;
  let loadedComposerContext: string | null = null;
  /**
   * Text of new cards that could not be saved. It waits here until the composer writes new cards
   * again. Typing replaces it with another draft.
   */
  let returnedDraft = "";
  /**
   * The card whose failed text fills the input, also after the user changed it. `cardId` is null for
   * a new card. Null as a whole when the input holds an ordinary draft.
   */
  let returnedTo: { cardId: string | null } | null = null;
  let loadedNamespaceId = untrack(() => namespaceId);
  /** `unsaved`, held here because a save can fail after the composer and its props are gone. */
  let store = untrack(() => unsaved);
  const hasPartition = (id: string) => partitions.some((partition) => partition.id === id);
  /** False once the composer is gone or shows another namespace. */
  const isShowing = (id: string) => !destroyed && namespaceId === id;
  const waitingHere = $derived(unsaved.in(namespaceId));
  /** The failed cards of one other namespace. They are restored after opening it. */
  const waitingElsewhere = $derived.by(() => {
    const [first, ...rest] = unsaved.outside(namespaceId);
    if (!first) return null;
    const name = otherNamespaces.find(({ id }) => id === first.namespaceId)?.name;
    return {
      name: name === undefined ? "another namespace" : `“${name}”`,
      cards: [first, ...rest.filter((card) => card.namespaceId === first.namespaceId)],
    };
  });

  function setAside(cardId: string | null, text: string, textPartitionId: string) {
    if (!text) return;
    store.add({
      namespaceId: loadedNamespaceId,
      cardId,
      content: text,
      partitionId: textPartitionId,
      kind: "text",
    });
  }

  /** Keep failed text that was put back but not saved, before the composer loses it. */
  function setAsideReturnedText() {
    if (returnedTo) {
      setAside(returnedTo.cardId, content.trim(), partitionId);
      content = "";
    }
    // Failed new cards wait in `returnedDraft` unless the input already shows them.
    if (returnedTo?.cardId !== null) setAside(null, returnedDraft, createPartitionId);
    returnedDraft = "";
    returnedTo = null;
  }

  // Runs before the effects below, which replace the text and the partition.
  $effect.pre(() => {
    const [nextNamespaceId, nextStore] = [namespaceId, unsaved];
    untrack(() => {
      if (nextNamespaceId !== loadedNamespaceId) setAsideReturnedText();
      loadedNamespaceId = nextNamespaceId;
      store = nextStore;
    });
  });

  export function focusInput() {
    textareaEl?.focus();
  }

  // Reconcile the selected partition after namespace navigation or deletion because this
  // component can be reused with a different partition list.
  $effect(() => {
    if (partitions.length === 0) return;
    if (!hasPartition(createPartitionId)) createPartitionId = defaultPartitionId;
    if (hasPartition(partitionId)) return;
    const own = mode === "create" ? createPartitionId : composerPartitionId();
    partitionId = hasPartition(own) ? own : defaultPartitionId;
  });

  $effect(() => {
    const context = editingCard
      ? `edit:${editingCard.id}`
      : selectedCards.length > 0
        ? `selection:${selectedCards.map(({ id }) => id).join(",")}`
        : "create";
    if (context === loadedComposerContext) return;
    // Do not focus on initial page load, when the board should receive single-key shortcuts.
    const opening = loadedComposerContext === null;
    loadedComposerContext = context;
    content = editingCard?.content ?? (context === "create" ? returnedDraft : "");
    returnedTo = context === "create" && returnedDraft ? { cardId: null } : null;
    cardType = content.startsWith("kozane-image:") ? "image" : "text";
    partitionId = context === "create" ? createPartitionId : composerPartitionId();
    const shouldFocus = !opening && !suppressNextAutoFocus;
    suppressNextAutoFocus = false;
    tick().then(() => {
      if (shouldFocus) textareaEl?.focus();
      if (textareaEl) autoResize(textareaEl);
    });
  });

  function autoResize(el: HTMLTextAreaElement) {
    // Set height to 0 first so scrollHeight always reports full content height.
    // Reading scrollHeight after overflow:hidden or height:auto gives only 1 row.
    el.style.overflowY = "hidden";
    el.style.height = "0";
    const style = getComputedStyle(el);
    const lineH = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.65;
    const padV = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const maxH = MAX_TEXTAREA_LINES * lineH + padV;
    if (el.scrollHeight > maxH) {
      el.style.height = maxH + "px";
      el.style.overflowY = "auto";
    } else {
      el.style.height = el.scrollHeight + "px";
    }
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (content.trim()) handleSubmit();
    }
    if (e.key === "Escape") {
      e.preventDefault();
      suppressNextAutoFocus = true;
      onCancel();
      textareaEl?.blur();
      tick().then(() => {
        suppressNextAutoFocus = false;
        textareaEl?.blur();
      });
    }
  }

  function handleSelectionShortcut(e: KeyboardEvent) {
    if (mode !== "selection") return;
    if (suspendShortcuts) return;
    const target = e.target as HTMLElement;
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable) return;

    const ids = selectedCards.map((card) => card.id);
    let handled = true;
    if (e.key === shortcuts.clearSelectionShortcut) onCancel();
    else if (e.key === shortcuts.copyCardIdShortcut && selectedCards.length === 1) copySelectedCardId();
    else if (e.key === shortcuts.bringCardToFrontShortcut && (selectedCards.length === 1 || allGlued)) onStackOrderChange?.(ids, "front");
    else if (e.key === shortcuts.sendCardToBackShortcut && (selectedCards.length === 1 || allGlued)) onStackOrderChange?.(ids, "back");
    else if (e.key === shortcuts.glueCardsShortcut && selectedCards.length >= 2) {
      if (allGlued) onUnglueSelected?.(ids);
      else onGlueSelected?.(ids);
    } else if (e.key === shortcuts.unglueCardShortcut && selectedCards.length >= 2 && primaryCard?.glueId) {
      onUnglueOne?.(primaryCard.id);
    } else if (e.key === shortcuts.moveCardsShortcut && otherNamespaces.length > 0) {
      showNamespacePicker = !showNamespacePicker;
    } else if (e.key === shortcuts.resizeCardShortcut && selectedCards.length === 1) {
      onResizeToggle?.(selectedCards[0].id);
    } else if (e.key === shortcuts.squashCardShortcut && squashableCard) {
      onSquashCard?.(squashableCard.id);
    } else if (e.key === shortcuts.openFileBrowserShortcut && onOpenFileBrowser) {
      onOpenFileBrowser();
    } else if (e.key === shortcuts.deleteCardsShortcut) onDeleteSelected?.(ids);
    else handled = false;

    if (handled) e.preventDefault();
  }

  async function handleSubmit() {
    const draft = content.trim();
    if (!draft) return;
    const card: UnsavedCard = {
      namespaceId,
      cardId: editingCard?.id ?? null,
      content: draft,
      partitionId,
      kind: "text",
    };
    content = "";
    returnedTo = null;
    if (card.cardId === null) returnedDraft = "";
    if (textareaEl) {
      textareaEl.style.height = "auto";
      textareaEl.focus();
    }
    const saved = await onSubmit(card.cardId, draft, card.partitionId);
    if (saved !== false) return;
    const returned =
      isShowing(card.namespaceId) &&
      (card.cardId === null
        ? returnNewCard(draft)
        : await returnEdit(card.cardId, draft, card.partitionId));
    if (!returned) store.add(card);
  }

  /**
   * Give the text of a failed new card back, after any other failed text. False when another draft
   * is open.
   */
  function returnNewCard(draft: string): boolean {
    const writing = mode === "create" && cardType === "text";
    if (writing && content !== "" && content !== returnedDraft) return false;
    returnedDraft = returnedDraft ? `${returnedDraft}\n${draft}` : draft;
    if (!writing) return true;
    content = returnedDraft;
    returnedTo = { cardId: null };
    void resizeInput();
    return true;
  }

  /** Open a card whose edit failed again. False when the user has moved on to something else. */
  async function returnEdit(
    cardId: string,
    draft: string,
    draftPartitionId: string,
  ): Promise<boolean> {
    const stillThere =
      mode === "selection" ? selectedCards.length === 1 && selectedCards[0].id === cardId : content === "";
    if (mode === "edit" || !stillThere) return false;
    onReopen?.(cardId);
    await tick();
    if (destroyed || editingCard?.id !== cardId) return false;
    content = draft;
    returnedTo = { cardId };
    if (hasPartition(draftPartitionId)) partitionId = draftPartitionId;
    await resizeInput();
    return true;
  }

  /** Text in the composer that exists nowhere else. */
  function openDraft(): UnsavedCard | null {
    const draft = cardType === "text" ? content.trim() : "";
    const kept = editingCard ? editingCard.content.trim() : returnedDraft.trim();
    if (!draft || draft === kept) return null;
    return { namespaceId, cardId: editingCard?.id ?? null, content: draft, partitionId, kind: "text" };
  }

  /** Put failed text back. An open draft takes its place in the list. */
  async function restoreText(text: UnsavedCard) {
    const open = openDraft();
    store.remove(text);
    if (open) store.add(open);
    if (text.cardId !== null && editingCard?.id !== text.cardId) {
      onReopen?.(text.cardId);
      await tick();
    }
    if (text.cardId !== null && editingCard?.id === text.cardId) {
      content = text.content;
      returnedTo = { cardId: text.cardId };
    } else {
      // A new card, or an edit of a card that no longer exists.
      if (mode !== "create") {
        onCancel();
        await tick();
      }
      returnedDraft = returnedDraft ? `${returnedDraft}\n${text.content}` : text.content;
      content = returnedDraft;
      returnedTo = { cardId: null };
    }
    cardType = "text";
    if (hasPartition(text.partitionId)) partitionId = text.partitionId;
    await resizeInput();
    textareaEl?.focus();
  }

  async function resizeInput() {
    await tick();
    if (textareaEl) autoResize(textareaEl);
  }

  // Pick the mode. Editing takes priority, then a selection of one or more cards, then create.
  let mode = $derived(
    editingCard ? "edit" : selectedCards.length >= 1 ? "selection" : "create",
  );

  let activePartitionColor = $derived(partitions.find((b) => b.id === partitionId));
  let borderColor = $derived(
    mode === "edit" ? (activePartitionColor?.dot ?? "var(--colors-neutral-border)") : "var(--colors-neutral-border)",
  );

  // In selection mode, check whether all selected cards share one glue group.
  let allGlued = $derived(
    selectedCards.length >= 2 &&
      selectedCards.every((c) => c.glueId !== null && c.glueId === selectedCards[0].glueId),
  );
</script>


<svelte:window onkeydown={handleSelectionShortcut} />

<div class={css({ backgroundColor: "ink.light", borderRadius: "0px", border: "1px solid color-mix(in srgb, token(colors.neutral.border) 97%, black)", padding: "10px 16px 14px", flexShrink: "0" })}>
  {#snippet unsavedRow(cards: UnsavedCard[], place: string)}
    {@const [card] = cards}
    {@const shown = card.kind === "image" ? "the image is uploaded" : card.content}
    <div role="alert" class={css({ display: "flex", alignItems: "center", gap: "6px", marginBottom: "8px", fontSize: "11px", color: "neutral.muted" })}>
      <span class={css({ flex: "1", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })} title={shown}>
        {cards.length === 1 ? "A card" : `${cards.length} cards`}{place} could not be saved: {shown}
      </span>
      {#if card.namespaceId === namespaceId}
        {#if card.kind === "image"}
          <button class={css({ padding: "3px 8px", border: "1px solid token(colors.neutral.border)", borderRadius: "2px", background: "transparent", fontFamily: "inherit", fontSize: "11px", cursor: "pointer", marginTop: "0" })} onclick={() => saveImageAgain(card)}>Save again</button>
        {:else}
          <button class={css({ padding: "3px 8px", border: "1px solid token(colors.neutral.border)", borderRadius: "2px", background: "transparent", fontFamily: "inherit", fontSize: "11px", cursor: "pointer", marginTop: "0" })} onclick={() => restoreText(card)}>Restore text</button>
        {/if}
      {:else}
        <span class={css({ flexShrink: "0" })}>Open that namespace to restore it</span>
      {/if}
      <button class={css({ padding: "3px 8px", border: "1px solid token(colors.neutral.border)", borderRadius: "2px", background: "transparent", fontFamily: "inherit", fontSize: "11px", cursor: "pointer", marginTop: "0" })} onclick={() => store.remove(card)}>{card.kind === "image" ? "Discard image" : "Discard text"}</button>
    </div>
  {/snippet}
  {#if waitingHere.length > 0}{@render unsavedRow(waitingHere, "")}{/if}
  {#if waitingElsewhere}{@render unsavedRow(waitingElsewhere.cards, ` in ${waitingElsewhere.name}`)}{/if}
  <!-- Partition selector and mode hint. -->
  <div class={css({ display: "flex", alignItems: "center", gap: "6px", marginBottom: "8px" })}>
    <PartitionDropdown
      {partitions}
      {partitionId}
      onChange={(id) => {
        partitionId = id;
        if (mode === "create") createPartitionId = id;
        if (mode === "edit") onPartitionChange?.(id);
        if (mode === "selection") onSelectionPartitionChange?.(selectedCards.map((c) => c.id), id);
      }}
    />
    {#if mode === "create"}
      <CardTypeDropdown value={cardType} disabled={uploading} onChange={(value) => { cardType = value; content = value === 'text' ? returnedDraft : ''; returnedTo = content ? { cardId: null } : null; imageError = ''; }} />
    {/if}
    {#if mode === "selection" && layerChoices.length > 1 && onSelectionLayerChange}
      <!-- Place the layer picker beside the partition picker because both move selected cards without changing their text. -->
      <LayerDropdown
        layers={layerChoices}
        layerId={selectionLayerId}
        onChange={(id) => onSelectionLayerChange?.(selectedCards.map((c) => c.id), id)}
      />
    {/if}
    {#if mode === "edit"}
      <button
        class={css({ marginLeft: "auto", background: "none", border: "none", cursor: "pointer", fontSize: "11px", color: "neutral.muted", fontFamily: "inherit", padding: "0" })}
        onclick={onCancel}
      >Esc to cancel</button>
    {:else if mode === "selection"}
      <span class={css({ marginLeft: "auto", fontSize: "11px", color: "neutral.muted" })}>
        {selectedCards.length} cards
      </span>
      <button
        class={css({ background: "none", border: "none", cursor: "pointer", fontSize: "13px", color: "neutral.muted", fontFamily: "inherit", padding: "0", lineHeight: "1", "&:hover": { color: "ink.black" } })}
        title="Clear selection"
        onclick={onCancel}
      >Clear selection</button>
    {/if}
  </div>

  {#if mode === "selection"}
    <SelectionActions
      {selectedCards}
      {allGlued}
      {primaryCard}
      {squashableCard}
      {resizingCardId}
      {otherNamespaces}
      {shortcuts}
      {copyStatus}
      bind:showNamespacePicker
      onCopyId={copySelectedCardId}
      {onStackOrderChange}
      {onResizeToggle}
      {onSquashCard}
      {onGlueSelected}
      {onUnglueSelected}
      {onUnglueOne}
      {onMoveToNamespace}
      {onOpenFileBrowser}
      {onDeleteSelected}
    />
  {:else}
    {#if cardType === 'image'}
      <input bind:this={imageInput} type="file" accept=".jpg,.jpeg,.png,.svg" aria-label="Choose image" hidden onchange={(event) => uploadImage(event.currentTarget.files?.[0])} disabled={uploading} />

      <div
        role="region"
        aria-label="Drop image here"
        aria-busy={uploading}
        class={css({ background: "ink.white", border: "1px dashed token(colors.neutral.border)", padding: "20px 10px", textAlign: "center", fontSize: "12px", color: "neutral.muted", marginBottom: "8px" })}
        ondragover={(event) => { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = uploading ? 'none' : 'copy'; }}
        ondrop={(event) => { event.preventDefault(); uploadImage(event.dataTransfer?.files[0]); }}
      >
        <span role="status">{uploading ? 'Uploading…' : 'Drop a JPEG, PNG, or SVG here'}</span>
        {#if imageError}<p role="alert">{imageError}</p>{/if}
      </div>
      <div class={css({ display: "flex", justifyContent: "flex-end", gap: "6px" })}>
      <button class={css({ padding: "3px 8px", border: "1px solid token(colors.neutral.border)", borderRadius: "2px", background: "transparent", fontFamily: "inherit", fontSize: "11px", cursor: "pointer", marginTop: "0" })} disabled={uploading} onclick={() => imageInput.click()}>Choose file</button>
      </div>
    {:else}
    <!-- Input row (create / edit) -->
    <div
      class={css({ display: "flex", alignItems: "center", gap: "8px", background: "ink.white", border: "1px solid", borderRadius: "0px", padding: "8px 10px", transition: "border-color 0.15s", marginBottom: "8px" })}
      style:border-color={borderColor}
    >
      <textarea
        class={css({ flex: "1", resize: "none", border: "none", background: "transparent", padding: "2px 0", fontSize: "12.5px", lineHeight: "1.65", fontFamily: "mono", color: "ink.black", minHeight: "24px" })}
        bind:this={textareaEl}
        bind:value={content}
        oninput={(e) => {
          if (mode === "create") returnedDraft = "";
          autoResize(e.currentTarget);
        }}
        onkeydown={handleKeyDown}
        aria-label={mode === "edit" ? "Edit card" : "Write a card"}
        placeholder={mode !== "edit" && newCardTarget ? `Add to ${newCardTarget}` : undefined}
        rows={1}
      ></textarea>

      <button
        class={css({ flexShrink: "0", width: "32px", height: "32px", borderRadius: "2px", border: "none", display: "flex", alignItems: "center", justifyContent: "center", transition: "background 0.15s" })}
        aria-label={mode === "edit" ? "Save" : "Create card"}
        style:background={content.trim() ? "var(--colors-ink-black)" : "var(--colors-neutral-disabled)"}
        style:cursor={content.trim() ? "pointer" : "default"}
        onclick={handleSubmit}
        disabled={!content.trim()}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
          <path
            d="M7 12V2M3 6l4-4 4 4"
            stroke={content.trim() ? "var(--colors-ink-white)" : "var(--colors-neutral-faded)"}
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
    </div>
    {/if}
  {/if}
</div>
