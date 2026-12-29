// Let the browser skip offscreen text layout only after it has measured the
// current content. Keep the card shell, keyboard focus and selection geometry.
let observer: ResizeObserver | undefined;

export function deferCardText(node: HTMLElement, _layout: readonly unknown[]) {
  if (
    typeof ResizeObserver === "undefined" ||
    typeof CSS === "undefined" ||
    !CSS.supports?.("content-visibility", "auto") ||
    !CSS.supports("contain-intrinsic-height", "1px")
  )
    return;
  observer ??= new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) {
      const element = target as HTMLElement;
      if (contentRect.height <= 0) continue;
      element.style.containIntrinsicHeight = contentRect.height + "px";
      element.style.contentVisibility = "auto";
    }
  });
  const sizes = observer;
  const refresh = () => {
    sizes.unobserve(node);
    node.style.removeProperty("content-visibility");
    node.style.removeProperty("contain-intrinsic-height");
    sizes.observe(node);
  };
  refresh();
  return {
    update: refresh,
    destroy() {
      sizes.unobserve(node);
    },
  };
}
