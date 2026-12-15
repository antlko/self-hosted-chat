/**
 * The colour palette of the app (ADR-016): 14 curated colours, the ONLY choices offered for a chat's colour theme, the chat-list colour and
 * the colour avatars. No free colour picker (people would pick unreadable combinations). Every value is a measured token: palette.test.ts
 * computes the WCAG contrast of each text / background pair in both themes (>= 4.5, the AA level for normal text) and checks that colors.css
 * carries exactly these values. Ids are stored on this device (never sent): never rename or remove one; only retune its colours.
 *
 * Per preset and theme: `accent` (links, buttons, header icons; text on it is `--accent-fg`), `bubble` (my outgoing bubble; text `--text`),
 * `row` (the chat's row in the list; text `--text`), `list` (the whole chat-list panel). Inside a coloured area `--text-2` is replaced by
 * TEXT2 (a little stronger than the default grey) so the secondary line stays AA on the tint. `avatar`: gradient of the generated photo,
 * white initials on both stops.
 */
export interface ThemeColors {
  accent: string;
  bubble: string;
  row: string;
  list: string;
}
export interface ColorPreset {
  id: string;
  /** Gradient stops of the generated avatar (white text on both, >= 4.5). */
  avatar: readonly [string, string];
  light: ThemeColors;
  dark: ThemeColors;
}

export const PALETTE: readonly ColorPreset[] = [
  { id: 'azure', avatar: ['#1c75ce', '#182aa0'], light: { accent: '#1463b3', bubble: '#d5e7f8', row: '#e8f2fc', list: '#f4f9fd' }, dark: { accent: '#66abf0', bubble: '#223b53', row: '#203041', list: '#1b252f' } },
  { id: 'sky', avatar: ['#157b9d', '#11356f'], light: { accent: '#106f8e', bubble: '#d5eff8', row: '#e8f7fc', list: '#f4fbfd' }, dark: { accent: '#3cc0ec', bubble: '#224753', row: '#203941', list: '#1b2a2f' } },
  { id: 'teal', avatar: ['#12827b', '#0d3f54'], light: { accent: '#0d7770', bubble: '#d5f8f6', row: '#e8fcfb', list: '#f4fdfc' }, dark: { accent: '#3cece0', bubble: '#225350', row: '#20413f', list: '#1b2f2e' } },
  { id: 'mint', avatar: ['#12824a', '#0d544b'], light: { accent: '#0e7c45', bubble: '#d5f8e7', row: '#e8fcf2', list: '#f4fdf9' }, dark: { accent: '#3cec94', bubble: '#22533b', row: '#204130', list: '#1b2f25' } },
  { id: 'lime', avatar: ['#4e8212', '#19540d'], light: { accent: '#46770d', bubble: '#e8f8d5', row: '#f3fce8', list: '#f9fdf4' }, dark: { accent: '#9aec3c', bubble: '#3c5322', row: '#324120', list: '#262f1b' } },
  { id: 'amber', avatar: ['#9d6b15', '#6f6f11'], light: { accent: '#8e6010', bubble: '#f8ebd5', row: '#fcf5e8', list: '#fdfaf4' }, dark: { accent: '#ecab3c', bubble: '#534122', row: '#413520', list: '#2f281b' } },
  { id: 'coral', avatar: ['#ce461c', '#a06918'], light: { accent: '#b33914', bubble: '#f8ddd5', row: '#fcede8', list: '#fdf6f4' }, dark: { accent: '#f08666', bubble: '#532e22', row: '#412820', list: '#2f1f1b' } },
  { id: 'ruby', avatar: ['#e01f32', '#b1431b'], light: { accent: '#bc1526', bubble: '#f8d5d9', row: '#fce8ea', list: '#fdf4f5' }, dark: { accent: '#f17480', bubble: '#532227', row: '#412023', list: '#2f1b1d' } },
  { id: 'rose', avatar: ['#dc1e70', '#ad1a24'], light: { accent: '#b8145b', bubble: '#f8d5e4', row: '#fce8f1', list: '#fdf4f8' }, dark: { accent: '#f174aa', bubble: '#532237', row: '#41202e', list: '#2f1b24' } },
  { id: 'orchid', avatar: ['#ca1cca', '#9b176b'], light: { accent: '#aa13aa', bubble: '#f8d5f8', row: '#fce8fc', list: '#fdf4fd' }, dark: { accent: '#f06af0', bubble: '#532253', row: '#412041', list: '#2f1b2f' } },
  { id: 'violet', avatar: ['#791fe0', '#981bb1'], light: { accent: '#7e23e7', bubble: '#e6d5f8', row: '#f2e8fc', list: '#f8f4fd' }, dark: { accent: '#b47df2', bubble: '#392253', row: '#2f2041', list: '#241b2f' } },
  { id: 'indigo', avatar: ['#1f2ce0', '#481bb1'], light: { accent: '#2330e7', bubble: '#d5d8f8', row: '#e8e9fc', list: '#f4f5fd' }, dark: { accent: '#868ef3', bubble: '#222553', row: '#202241', list: '#1b1c2f' } },
  { id: 'slate', avatar: ['#56769f', '#46497c'], light: { accent: '#476690', bubble: '#e0e6ee', row: '#eef2f6', list: '#f7f8fa' }, dark: { accent: '#8da7c9', bubble: '#2e3948', row: '#282f39', list: '#1f242b' } },
  { id: 'cocoa', avatar: ['#956c50', '#726740'], light: { accent: '#855d42', bubble: '#eee5e0', row: '#f6f1ee', list: '#faf8f7' }, dark: { accent: '#c69f86', bubble: '#48382e', row: '#392f28', list: '#2b241f' } },
];

/** The app's own theme tokens the pairs are measured against (styles/base.css). */
export const THEME = {
  light: { text: '#0b0f13', panel: '#ffffff', accentFg: '#ffffff', text2: '#4f5b66' },
  dark: { text: '#f1f4f7', panel: '#1f2c3a', accentFg: '#07121d', text2: '#b4c3d1' },
} as const;

export const PALETTE_IDS: readonly string[] = PALETTE.map((p) => p.id);
export const paletteById = (id: string | undefined | null): ColorPreset | undefined => (id ? PALETTE.find((p) => p.id === id) : undefined);
/** Anything (storage) -> a known palette id or ''. */
export const sanitizeColorId = (v: unknown): string => (typeof v === 'string' && PALETTE_IDS.includes(v) ? v : '');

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
