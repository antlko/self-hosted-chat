import { signal } from '@preact/signals';
import { lsGet, lsSet } from '../../app/storage';

/** Rail = avatars only. Below SNAP the width snaps to RAIL; from SNAP up the list is at least MIN wide. */
export const SIDEBAR_RAIL = 80;
export const SIDEBAR_SNAP = 150;
export const SIDEBAR_MIN = 260;
export const SIDEBAR_DEFAULT = 340;
export const SIDEBAR_KEY = 'sidebar-w';
/** The open chat keeps at least this much. */
export const CHAT_MIN = 320;

/** Widest list: 70 % of the viewport, but the chat pane keeps CHAT_MIN. */
export const maxWidth = (vw: number = typeof innerWidth === 'number' ? innerWidth : 1280): number => Math.max(SIDEBAR_MIN, Math.min(Math.floor(vw * 0.7), vw - CHAT_MIN));

export const clampWidth = (n: number, vw?: number): number => {
  if (!Number.isFinite(n)) return SIDEBAR_DEFAULT;
  if (n < SIDEBAR_SNAP) return SIDEBAR_RAIL;
  return Math.min(maxWidth(vw), Math.max(SIDEBAR_MIN, Math.round(n)));
};

/** Drag with hysteresis: the rail is entered below 130 px and left above 170 px, so the pointer cannot flicker between the two. */
export const dragWidth = (raw: number, cur: number): number => (cur === SIDEBAR_RAIL ? raw <= 170 : raw < 130) ? SIDEBAR_RAIL : Math.max(raw, SIDEBAR_MIN);

/** Next width for an arrow key: the dead zone between the rail and MIN is crossed in one step. */
export function stepWidth(cur: number, delta: number): number {
  if (cur <= SIDEBAR_RAIL) return delta > 0 ? SIDEBAR_MIN : SIDEBAR_RAIL;
  if (cur <= SIDEBAR_MIN && delta < 0) return SIDEBAR_RAIL;
  return cur + delta;
}

export function loadWidth(): number {
  const raw = lsGet(SIDEBAR_KEY);
  return raw === null ? SIDEBAR_DEFAULT : clampWidth(Number(raw));
}
export const saveWidth = (n: number): void => lsSet(SIDEBAR_KEY, String(clampWidth(n)));

/** True while the sidebar is the avatar-only rail on a wide screen (drives ChatList/ChatRow rendering; phones never get it). */
const wide = typeof matchMedia === 'function' ? matchMedia('(min-width: 768px)') : null;
let wantRail = loadWidth() === SIDEBAR_RAIL;
export const railMode = signal(wantRail && !!wide?.matches);
export function setRail(on: boolean): void {
  wantRail = on;
  railMode.value = on && !!wide?.matches;
}
wide?.addEventListener?.('change', () => (railMode.value = wantRail && wide.matches));
