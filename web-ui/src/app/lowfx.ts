/**
 * Low-effects mode: `<html data-lowfx>` turns the expensive glass off (backdrop-filter on menus/overlays/call buttons, the wallpaper blur
 * filter). It is set once at start when the user asks for less transparency (prefers-reduced-transparency) or the device is weak
 * (deviceMemory <= 2 GB or <= 2 logical cores). Normal devices never get the attribute, so nothing changes for them.
 */
export interface FxProbe {
  deviceMemory?: number;
  hardwareConcurrency?: number;
  reducedTransparency?: boolean;
}

export function isLowFx(p: FxProbe): boolean {
  if (p.reducedTransparency) return true;
  if (typeof p.deviceMemory === 'number' && p.deviceMemory > 0 && p.deviceMemory <= 2) return true;
  if (typeof p.hardwareConcurrency === 'number' && p.hardwareConcurrency > 0 && p.hardwareConcurrency <= 2) return true;
  return false;
}

export function initLowFx(): boolean {
  const nav = navigator as Navigator & { deviceMemory?: number };
  let reduced: boolean;
  try {
    reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-transparency: reduce)').matches;
  } catch {
    reduced = false;
  }
  const low = isLowFx({ deviceMemory: nav.deviceMemory, hardwareConcurrency: nav.hardwareConcurrency, reducedTransparency: reduced });
  if (low) document.documentElement.setAttribute('data-lowfx', '');
  else document.documentElement.removeAttribute('data-lowfx');
  return low;
}

/** True when the glass effects are off (read by code that sets filters inline, e.g. the wallpaper blur). */
export function lowFx(): boolean {
  return typeof document !== 'undefined' && document.documentElement.hasAttribute('data-lowfx');
}
