import { describe, expect, it } from 'vitest';
import { isValidAvatar } from '../../engine/body';
import { PALETTE } from './palette';
import { avatarGlyphs, drawPresetAvatar, glyphSize, renderPresetAvatar } from './presetAvatar';
import { fakeJpeg } from '../wallpaper/jpeg.testutil';

function recorder() {
  const stops: string[] = [];
  const calls: unknown[][] = [];
  const ctx = {
    fillStyle: '' as unknown,
    font: '',
    textAlign: 'start' as CanvasTextAlign,
    textBaseline: 'alphabetic' as CanvasTextBaseline,
    createLinearGradient: () => ({ addColorStop: (_: number, c: string) => void stops.push(c) }) as unknown as CanvasGradient,
    fillRect: (...a: number[]) => void calls.push(['rect', ...a]),
    fillText: (...a: unknown[]) => void calls.push(['text', ...a]),
  };
  return { ctx, stops, calls };
}

describe('preset avatar', () => {
  it('draws the preset gradient and the glyphs in white; unknown preset draws nothing', () => {
    for (const p of PALETTE) {
      const r = recorder();
      expect(drawPresetAvatar(r.ctx, p.id, 'AB')).toBe(true);
      expect(r.stops).toEqual([...p.avatar]);
      expect(r.calls[0]).toEqual(['rect', 0, 0, 128, 128]);
      expect(r.calls[1]![1]).toBe('AB');
      expect(r.ctx.fillStyle).toBe('#ffffff');
    }
    const r = recorder();
    expect(drawPresetAvatar(r.ctx, 'nope', 'A')).toBe(false);
    expect(r.calls).toEqual([]);
  });
  it('keeps at most two symbols (an emoji is one); nothing for blank text', () => {
    expect(avatarGlyphs('  Abc ')).toBe('Ab');
    expect(avatarGlyphs('😀')).toBe('😀');
    expect(avatarGlyphs('   ')).toBe('');
    expect(glyphSize(1)).toBeGreaterThan(glyphSize(2));
    const r = recorder();
    drawPresetAvatar(r.ctx, 'sky', '');
    expect(r.calls.length).toBe(1);
  });
  it('renders a valid avatar string through the shared JPEG pipeline', async () => {
    const jpeg = fakeJpeg(128, 128, 200);
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => recorder().ctx,
      toBlob: (cb: (b: Blob | null) => void) => cb(new Blob([jpeg as BlobPart], { type: 'image/jpeg' })),
    } as unknown as HTMLCanvasElement;
    const s = await renderPresetAvatar('azure', 'AB', canvas);
    expect(isValidAvatar(s)).toBe(true);
    expect(s.length).toBeLessThanOrEqual(24000);
    await expect(renderPresetAvatar('nope', 'A', canvas)).rejects.toMatchObject({ code: 'encode' });
  });
});
