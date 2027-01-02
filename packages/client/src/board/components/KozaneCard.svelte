<script lang="ts">
  import { deferCardText } from "../lib/card-visibility.js";
  import { useImageResolver } from "../../rendering/image-context.js";
  const resolveImageUrl = useImageResolver();
  import { imagePath } from "../../images.js";
  import { css } from "../../styles/css.js";
  import type { CardWithGlue, PartitionWithColor } from "@kozane/core";
  import InlineContent from "../../rendering/InlineContent.svelte";

  interface Props {
    card: CardWithGlue;
    color: PartitionWithColor;
    isSelected: boolean;
    isPrimaryUnglue: boolean;
    isComposing: boolean;
    dimmed: boolean;
    isDragging: boolean;
    zIndex?: number;
    showFooters: boolean;
    cardWidth: number;
    fontSize: number;
    fontFamily: string;
    /** Show the right-edge resize handle when the resize shortcut is active. */
    isResizing?: boolean;
    /** The server has not created this card yet, so it cannot be used. */
    pending?: boolean;
    /**
     * Optional tag-link builder supplied by the caller that knows the current namespace.
     * Without it, mark tags without making them links.
     */
    tagHref?: (tag: string) => string;
    onCardMouseDown: (e: MouseEvent) => void;
    onCardClick: (e: MouseEvent) => void;
    onCardDblClick: () => void;
    onResizeMouseDown?: (e: MouseEvent) => void;
  }

  let {
    card,
    color,
    isSelected,
    isPrimaryUnglue,
    isComposing,
    dimmed,
    isDragging,
    zIndex = 0,
    showFooters,
    cardWidth,
    fontSize,
    fontFamily,
    isResizing = false,
    pending = false,
    tagHref,
    onCardMouseDown,
    onCardClick,
    onCardDblClick,
    onResizeMouseDown,
  }: Props = $props();

  const imageUrl = $derived(imagePath(card.content));

  let background = $derived(
    isPrimaryUnglue
      ? "var(--colors-select-bg)"
      : isSelected
        ? "var(--colors-select-surface)"
        : "var(--colors-ink-white)",
  );

  let border = $derived(
    isComposing
      ? `1px solid ${color.dot}`
      : isSelected || isPrimaryUnglue
        ? "1px solid var(--colors-select-accent)"
        : imageUrl
          ? "1px solid transparent"
          : "1px solid var(--colors-neutral-card)",
  );

  function isLinkEvent(event: Event): boolean {
    return event.target instanceof Element && event.target.closest("a") !== null;
  }
</script>

<div
  role="button"
  aria-label={card.content ? `Card: ${card.content}` : "Empty card"}
  aria-pressed={isSelected}
  aria-busy={pending || undefined}
  aria-disabled={pending || undefined}
  tabindex="0"
  data-card-id={pending ? undefined : card.id}
  data-pending-card-id={pending ? card.id : undefined}
  onmousedown={(event) => {
    // A press on a pending card must not start a gesture on the canvas behind it either.
    if (pending) event.stopPropagation();
    else onCardMouseDown(event);
  }}
  onclick={(event) => { if (!pending && !isLinkEvent(event)) onCardClick(event); }}
  ondblclick={(event) => { if (!pending && !isLinkEvent(event)) onCardDblClick(); }}
  onkeydown={(e) => {
    if (pending || isLinkEvent(e)) return;
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    onCardDblClick();
  }}
  style:position="absolute"
  style:left="{card.posX}px"
  style:top="{card.posY}px"
  style:width="{cardWidth}px"
  style:background={background}
  style:border-radius="0px"
  style:border={border}
  style:box-shadow={isDragging
    ? "0 1px 2px rgba(0,0,0,0.07)"
    : "none"}
  style:cursor={pending ? "progress" : isDragging ? "grabbing" : "grab"}
  style:user-select="none"
  style:pointer-events="auto"
  style:opacity={dimmed ? 0.3 : 1}
  style:transition="opacity 0.18s, box-shadow 0.1s, background 0.1s"
  style:z-index={isDragging ? 2147483647 : zIndex}
>
  <!-- Image height follows its intrinsic ratio as the card width changes. -->
  {#if imageUrl}
    <img src={resolveImageUrl(imageUrl)} alt="Card attachment" loading="lazy" decoding="async" draggable="false" style="display: block; width: 100%; height: auto" />
  {:else}
  <!-- Content -->
  <div
    use:deferCardText={[card.content, cardWidth, fontSize, fontFamily, tagHref]}
    class={css({ padding: "8px 10px", lineHeight: "1.65", minHeight: "44px", wordBreak: "break-word", whiteSpace: "pre-wrap" })}
    style:font-size="{fontSize}px"
    style:font-family={fontFamily}
    style:color={card.content ? "var(--colors-ink-content)" : "var(--colors-neutral-placeholder)"}
  >
    {#if card.content}
      <InlineContent source={card.content} {tagHref} />
    {:else}Empty card…{/if}
  </div>

  {/if}

  <!-- Overlay image metadata so it does not add to the image height. -->
  <div class={css({ display: "flex", alignItems: "center", padding: "4px 9px 7px", fontSize: "10px", color: "neutral.muted", gap: "6px" })} style:visibility={showFooters ? "visible" : "hidden"} style:position={imageUrl ? "absolute" : undefined} style:bottom={imageUrl ? "0" : undefined} style:left={imageUrl ? "0" : undefined} style:right={imageUrl ? "0" : undefined} style:background={imageUrl ? background : undefined}>
    {#if card.glueId}
      <span class={css({ display: "flex", alignItems: "center", gap: "3px" })}>
        <svg width="9" height="9" viewBox="0 0 9 9" fill="none">
          <circle cx="1.5" cy="4.5" r="1.5" fill="var(--colors-neutral-muted)" />
          <circle cx="7.5" cy="4.5" r="1.5" fill="var(--colors-neutral-muted)" />
          <line x1="3" y1="4.5" x2="6" y2="4.5" stroke="var(--colors-neutral-muted)" stroke-width="1" />
        </svg>
      </span>
    {/if}

    {#if card.taskspaceId}
      <span class={css({ padding: "1px 5px", borderRadius: "2px", background: "taskspace.bg", color: "taskspace.text", fontSize: "9px", fontWeight: "500", letterSpacing: "0.05em" })}>
        taskspace
      </span>
    {/if}

    <span class={css({ display: "flex", alignItems: "center", gap: "4px", flexShrink: "0", marginLeft: "auto" })}>
      <span
        class={css({ width: "6px", height: "6px", borderRadius: "50%", flexShrink: "0" })}
        style:background={color.dot}
      ></span>
      <span class={css({ fontSize: "9.5px", color: "neutral.subtle", fontWeight: "500", letterSpacing: "0.03em", maxWidth: "90px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" })}>
        {color.name}
      </span>
    </span>
  </div>

  <!-- Show the resize handle only while armed so it cannot intercept ordinary drags
       or rectangle selections. Center it over the card's right edge. -->
  {#if isResizing}
    <button
      class={css({ position: "absolute", top: "0", bottom: "0", width: "9px", padding: "0", border: "none", borderRadius: "1px", cursor: "ew-resize" })}
      aria-label="Drag to resize card width"
      data-resize-handle="true"
      style:right="-5px"
      style:background="var(--colors-select-accent)"
      style:opacity="0.55"
      onmousedown={(e) => {
        // Prevent a card drag while the canvas handles resizing.
        e.stopPropagation();
        e.preventDefault();
        onResizeMouseDown?.(e);
      }}
      onclick={(e) => e.stopPropagation()}
      ondblclick={(e) => e.stopPropagation()}
    ></button>
  {/if}
</div>
