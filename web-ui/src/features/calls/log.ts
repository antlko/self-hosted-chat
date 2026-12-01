import { signal } from '@preact/signals';
import { lsGet, lsSet } from '../../app/storage';
import type { EndReason } from '../../calls/types';

/**
 * What became of each call on THIS device (shown in the call bubble: missed / declined / duration). Only call ids and outcomes,
 * no keys, names or content. Capped at 300 entries.
 */
export interface Outcome {
  r: EndReason;
  o: boolean;
  d: number;
}
const KEY = 'calls.log';
let cache: Record<string, Outcome> | null = null;
export const logVersion = signal(0);

function load(): Record<string, Outcome> {
  if (cache) return cache;
  try {
    const o = JSON.parse(lsGet(KEY) ?? '{}') as unknown;
    cache = typeof o === 'object' && o !== null ? (o as Record<string, Outcome>) : {};
  } catch {
    cache = {};
  }
  return cache;
}

export function recordOutcome(callId: string, o: { reason: EndReason; outgoing: boolean; durationMs: number }): void {
  const c = load();
  c[callId] = { r: o.reason, o: o.outgoing, d: Math.round(o.durationMs / 1000) };
  const ids = Object.keys(c);
  for (const id of ids.slice(0, Math.max(0, ids.length - 300))) delete c[id];
  lsSet(KEY, JSON.stringify(c));
  logVersion.value++;
}

export function outcomeOf(callId: string): Outcome | undefined {
  void logVersion.value; // subscribe
  return load()[callId];
}

/** True when this call id already has an outcome (does not subscribe). */
export function hasOutcome(callId: string): boolean {
  return load()[callId] !== undefined;
}

export function resetLogCache(): void {
  cache = null;
}

export function fmtDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  const h = Math.floor(m / 60);
  const mm = String(h ? m % 60 : m).padStart(h ? 2 : 1, '0');
  return `${h ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}
