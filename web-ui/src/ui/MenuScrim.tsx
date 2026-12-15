/**
 * The dimmed backdrop of a context menu (message menu, chat-row menu): everything except the target (a bubble, a chat row) is dimmed and, unless the
 * device is in low-effects mode (CSS `--scrim-blur`), softly blurred. The target stays in place: the scrim is clipped with a rounded hole at its
 * rectangle (viewport coordinates), so no copy of the target is drawn. Not interactive (the menu's own outside-click handler closes the menu).
 * Styles: features/messages/menu.css (`.menu-scrim`).
 */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** `path()` for `clip-path: evenodd`: the whole viewport minus a rounded rectangle (outset 1 px so no dim halo shows at the target's edge). */
export function holePath(vw: number, vh: number, r: Rect | null, radius = 16): string {
  const all = `M0 0H${vw}V${vh}H0Z`;
  if (!r) return all;
  const x = Math.round(r.left) - 1;
  const y = Math.round(r.top) - 1;
  const w = Math.round(r.right - r.left) + 2;
  const h = Math.round(r.bottom - r.top) + 2;
  const k = Math.max(0, Math.min(radius, w / 2, h / 2));
  return `${all}M${x + k} ${y}H${x + w - k}A${k} ${k} 0 0 1 ${x + w} ${y + k}V${y + h - k}A${k} ${k} 0 0 1 ${x + w - k} ${y + h}H${x + k}A${k} ${k} 0 0 1 ${x} ${y + h - k}V${y + k}A${k} ${k} 0 0 1 ${x + k} ${y}Z`;
}

export function MenuScrim({ rect, phase, radius }: { rect: Rect | null; phase: string; radius?: number }) {
  const clip = rect ? `path(evenodd, '${holePath(innerWidth, innerHeight, rect, radius)}')` : undefined;
  return <div class="menu-scrim" data-phase={phase} aria-hidden="true" data-testid="menu-scrim" style={clip ? { clipPath: clip, WebkitClipPath: clip } : undefined} />;
}
