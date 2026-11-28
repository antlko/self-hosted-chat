// @vitest-environment node
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const pub = join(import.meta.dirname, '..', '..', 'public');
const manifest = JSON.parse(readFileSync(join(pub, 'manifest.webmanifest'), 'utf8')) as { name: string; short_name: string; display: string; start_url: string; scope: string; id: string; theme_color: string; background_color: string; icons: { src: string; sizes: string; type: string; purpose: string }[] };

function pngSize(file: string): [number, number] {
  const b = readFileSync(file);
  expect(b.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe('web app manifest', () => {
  it('is installable: name, standalone, start_url, scope', () => {
    expect(manifest.name && manifest.short_name).toBeTruthy();
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });
  it('icons exist with the declared sizes; 192, 512 and a maskable', () => {
    const png = manifest.icons.filter((i) => i.type === 'image/png');
    for (const i of png) {
      const f = join(pub, i.src);
      expect(existsSync(f), i.src).toBe(true);
      const [w, h] = i.sizes.split('x').map(Number);
      expect(pngSize(f)).toEqual([w, h]);
    }
    expect(png.some((i) => i.sizes === '192x192' && i.purpose === 'any')).toBe(true);
    expect(png.some((i) => i.sizes === '512x512' && i.purpose === 'any')).toBe(true);
    expect(png.some((i) => i.sizes === '512x512' && i.purpose === 'maskable')).toBe(true);
    expect(pngSize(join(pub, 'icons/apple-touch-icon.png'))).toEqual([180, 180]);
    expect(pngSize(join(pub, 'icons/badge-96.png'))).toEqual([96, 96]);
  });
  it('index.html links the manifest, apple tags and light/dark theme colours', () => {
    const html = readFileSync(join(pub, '..', 'index.html'), 'utf8');
    for (const s of ['rel="manifest"', 'apple-mobile-web-app-capable', 'apple-mobile-web-app-status-bar-style', 'rel="apple-touch-icon"', '(prefers-color-scheme: light)', '(prefers-color-scheme: dark)']) expect(html).toContain(s);
  });
});
