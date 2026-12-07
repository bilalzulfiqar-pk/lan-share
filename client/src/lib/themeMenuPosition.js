/**
 * Computes fixed viewport coordinates for the theme picker menu so it stays
 * tethered to its trigger button without overflowing any viewport edge.
 */
export function computeThemeMenuPosition({
  anchorRect,
  menuWidth = 320,
  menuHeight = 320,
  viewportWidth = 1024,
  viewportHeight = 768,
  gap = 8,
  edgePadding = 12,
}) {
  const safeViewportW = Math.max(0, Number(viewportWidth) || 0);
  const safeViewportH = Math.max(0, Number(viewportHeight) || 0);
  const pad = safeViewportW > 0 && safeViewportW < 360 ? Math.min(edgePadding, 8) : edgePadding;

  const effectiveWidth = Math.min(Number(menuWidth) || 320, Math.max(0, safeViewportW - pad * 2));
  const effectiveHeight = Math.min(Number(menuHeight) || 320, Math.max(0, safeViewportH - pad * 2));

  const spaceBelow = safeViewportH - anchorRect.bottom;
  const openUp = spaceBelow < effectiveHeight + gap && anchorRect.top > spaceBelow;

  // Prefer right-aligned to the trigger when space on the left permits;
  // otherwise anchor to trigger left and clamp strictly inside viewport margins.
  const preferredLeft = anchorRect.right >= effectiveWidth + pad
    ? anchorRect.right - effectiveWidth
    : anchorRect.left;
  const maxLeft = Math.max(pad, safeViewportW - effectiveWidth - pad);
  const left = Math.round(Math.max(pad, Math.min(preferredLeft, maxLeft)));

  const preferredTop = openUp
    ? anchorRect.top - gap - effectiveHeight
    : anchorRect.bottom + gap;
  const maxTop = Math.max(pad, safeViewportH - effectiveHeight - pad);
  const top = Math.round(Math.max(pad, Math.min(preferredTop, maxTop)));

  const anchorCenterX = anchorRect.left + (anchorRect.width || 0) / 2;
  const originX = Math.round(Math.max(12, Math.min(Math.max(12, effectiveWidth - 12), anchorCenterX - left)));

  return {
    top,
    left,
    transformOrigin: `${originX}px ${openUp ? 'bottom' : 'top'}`,
  };
}
