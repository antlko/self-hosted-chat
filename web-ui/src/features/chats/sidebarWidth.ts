import { lsGet, lsSet } from '../../app/storage';

export const SIDEBAR_MIN = 260;
export const SIDEBAR_MAX = 480;
export const SIDEBAR_DEFAULT = 340;
export const SIDEBAR_KEY = 'sidebar-w';

export const clampWidth = (n: number): number => (Number.isFinite(n) ? Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(n))) : SIDEBAR_DEFAULT);

export function loadWidth(): number {
  const raw = lsGet(SIDEBAR_KEY);
  return raw === null ? SIDEBAR_DEFAULT : clampWidth(Number(raw));
}
export const saveWidth = (n: number): void => lsSet(SIDEBAR_KEY, String(clampWidth(n)));
