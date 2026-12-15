/**
 * The colour palette of the app (ADR-016): 14 curated colours, the ONLY choices offered for a generated photo (a person's or a group's) and the
 * `c-<id>` profile background. No free colour picker there (people would pick unreadable combinations). Every pair is a measured token:
 * palette.test.ts checks white initials on both gradient stops (>= 4.5, the AA level for normal text). Ids are stored (a profile background id
 * travels to contacts): never rename or remove one; only retune its colours. (The per-chat colour theme and the chat-list colour were removed
 * on 2026-12-15; the app's own themes are features/themes.)
 */
export interface ColorPreset {
  id: string;
  /** Gradient stops of the generated photo / profile colour (white text on both, >= 4.5). */
  avatar: readonly [string, string];
}

export const PALETTE: readonly ColorPreset[] = [
  { id: 'azure', avatar: ['#1c75ce', '#182aa0'] },
  { id: 'sky', avatar: ['#157b9d', '#11356f'] },
  { id: 'teal', avatar: ['#12827b', '#0d3f54'] },
  { id: 'mint', avatar: ['#12824a', '#0d544b'] },
  { id: 'lime', avatar: ['#4e8212', '#19540d'] },
  { id: 'amber', avatar: ['#9d6b15', '#6f6f11'] },
  { id: 'coral', avatar: ['#ce461c', '#a06918'] },
  { id: 'ruby', avatar: ['#e01f32', '#b1431b'] },
  { id: 'rose', avatar: ['#dc1e70', '#ad1a24'] },
  { id: 'orchid', avatar: ['#ca1cca', '#9b176b'] },
  { id: 'violet', avatar: ['#791fe0', '#981bb1'] },
  { id: 'indigo', avatar: ['#1f2ce0', '#481bb1'] },
  { id: 'slate', avatar: ['#56769f', '#46497c'] },
  { id: 'cocoa', avatar: ['#956c50', '#726740'] },
];

export const paletteById = (id: string | undefined | null): ColorPreset | undefined => (id ? PALETTE.find((p) => p.id === id) : undefined);

// ---- WCAG 2 contrast ------------------------------------------------------------------------------------------

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
/** Relative luminance of #rrggbb. */
export function luminance(hex: string): number {
  const n = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!n) return 0;
  const v = parseInt(n, 16);
  return 0.2126 * channel((v >> 16) & 255) + 0.7152 * channel((v >> 8) & 255) + 0.0722 * channel(v & 255);
}
/** WCAG contrast ratio of two #rrggbb colours (1..21). */
export function contrast(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
