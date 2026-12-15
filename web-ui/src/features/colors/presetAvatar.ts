/**
 * Photos made of a palette colour (ADR-016): a diagonal gradient in the preset's two stops with the initials (or an emoji) in white,
 * drawn on a 128x128 canvas and encoded by the SAME pipeline as a cropped picture (avatarImage.fitAvatar: JPEG, quality lowered to fit, metadata
 * stripped, base64). The result goes through the existing paths (`engine.setGroupPhoto` / `engine.setProfile`): the wire carries an ordinary
 * photo, nothing about colours. Lazy chunk (the editor imports it).
 */
import { AVATAR_PX, AvatarError, fitAvatar } from '../profile/avatarImage';
import { paletteById } from './palette';

/** At most two user-perceived symbols (an emoji counts as one); anything else is cut. */
export function avatarGlyphs(text: string): string {
  const seg = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  const parts = seg ? [...seg.segment(text.trim())].map((s) => s.segment) : [...text.trim()];
  return parts.slice(0, 2).join('');
}

/** Font size so that two wide letters still fit with a margin. */
export const glyphSize = (n: number, px = AVATAR_PX): number => Math.round(px * (n <= 1 ? 0.5 : 0.4));

export type DrawCtx = Pick<CanvasRenderingContext2D, 'createLinearGradient' | 'fillRect' | 'fillText'> & { fillStyle: unknown; font: string; textAlign: CanvasTextAlign; textBaseline: CanvasTextBaseline };

/** Paints the preset on `ctx` (px x px). Unknown preset: false and nothing drawn. */
export function drawPresetAvatar(ctx: DrawCtx, presetId: string, text: string, px = AVATAR_PX): boolean {
  const p = paletteById(presetId);
  if (!p) return false;
  const g = ctx.createLinearGradient(0, 0, px, px);
  g.addColorStop(0, p.avatar[0]);
  g.addColorStop(1, p.avatar[1]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, px, px);
  const glyphs = avatarGlyphs(text);
  if (glyphs) {
    const n = [...glyphs].length;
    ctx.fillStyle = '#ffffff';
    ctx.font = `600 ${glyphSize(n, px)}px -apple-system, BlinkMacSystemFont, "Roboto Flex", "Segoe UI", Roboto, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(glyphs, px / 2, px / 2 + px * 0.02);
  }
  return true;
}

/** The base64 JPEG (<= 24,000 chars) of the preset avatar. `canvas` is injectable for tests. */
export async function renderPresetAvatar(presetId: string, text: string, canvas: HTMLCanvasElement = document.createElement('canvas')): Promise<string> {
  canvas.width = AVATAR_PX;
  canvas.height = AVATAR_PX;
  const ctx = canvas.getContext('2d');
  if (!ctx || !drawPresetAvatar(ctx, presetId, text)) throw new AvatarError('encode', 'no canvas');
  try {
    return await fitAvatar(
      (q) =>
        new Promise<Uint8Array>((res, rej) =>
          canvas.toBlob((blob) => (blob && blob.type === 'image/jpeg' ? void blob.arrayBuffer().then((a) => res(new Uint8Array(a)), rej) : rej(new AvatarError('encode', 'no jpeg'))), 'image/jpeg', q),
        ),
    );
  } finally {
    canvas.width = canvas.height = 0;
  }
}
