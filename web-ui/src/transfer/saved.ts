/** What became of a transfer, kept on this device so the chat card still says it after a reload (never contents, only a word). */
const KEY = 'xfer.saved';
export type Terminal = 'done' | 'declined' | 'canceled';
const MAX = 300;

function read(): Record<string, [Terminal, number]> {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    return o && typeof o === 'object' ? (o as Record<string, [Terminal, number]>) : {};
  } catch {
    return {};
  }
}

export function saveTerminal(id: string, t: Terminal, now: number = Date.now()): void {
  try {
    const m = read();
    m[id] = [t, now];
    const keys = Object.keys(m);
    if (keys.length > MAX) for (const k of keys.sort((a, b) => m[a]![1] - m[b]![1]).slice(0, keys.length - MAX)) delete m[k];
    localStorage.setItem(KEY, JSON.stringify(m));
  } catch {
    /* storage blocked: the card shows the live state only */
  }
}

export function loadSaved(id: string): Terminal | null {
  const v = read()[id]?.[0];
  return v === 'done' || v === 'declined' || v === 'canceled' ? v : null;
}
