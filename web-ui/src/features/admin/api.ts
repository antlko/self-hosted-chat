export interface ApiError extends Error {
  status: number;
}

/** REST helper of the admin screens (the engine does not wrap /api/admin/*). Throws an ApiError with the HTTP status (0 = network). */
export async function api<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method, signal, credentials: 'same-origin', headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    throw Object.assign(new Error('network'), { status: 0, cause: e }) as ApiError;
  }
  if (!res.ok) throw Object.assign(new Error(String(res.status)), { status: res.status }) as ApiError;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export interface Totals {
  requests: number;
  resp2xx: number;
  resp4xx: number;
  resp5xx: number;
  httpBytesIn: number;
  httpBytesOut: number;
  rateLimited: number;
  failedLogins: number;
  registrations: number;
  messages: number;
  dms: number;
  wsConnects: number;
  wsBytesIn: number;
  wsBytesOut: number;
}
export interface Sample {
  t: number;
  d: Totals;
  online: number;
  heapBytes: number;
  cpuPct: number;
  goroutines: number;
}
/** GET /api/admin/stats (docs/BACKEND.md). Aggregate numbers only. */
export interface Stats {
  now: string;
  startedAt: string;
  uptimeSec: number;
  build: { version: string; web: string; go: string; os: string; arch: string };
  process: { heapBytes: number; sysBytes: number; rssBytes?: number; goroutines: number; cpuPct: number; gcCount: number };
  host: { cpus: number; load: number[] | null; memTotal?: number; memAvailable?: number };
  db: { sizeBytes: number; poolInUse: number; poolTotal: number; poolMax: number; pingMs: number };
  storage: { mediaBytes: number; mediaFiles: number; bigFiles: number; diskTotal: number; diskFree: number };
  counts: {
    total: number; active: number; disabled: number; deleted: number; admins: number; seenToday: number; seenWeek: number; newWeek: number;
    chats: number; messagesStored: number; sessions: number; pushSubscriptions: number; queuedToDevice: number; invitesRegistration: number; invitesChat: number;
  };
  online: { connections: number; users: number };
  traffic: Totals;
  rates: { minute: Totals; hour: Totals; day: Totals };
  retention: { lastRunAt: string | null; ok?: boolean; messages?: number; chats?: number };
  calls: { mode: 'cloudflare' | 'turn' | 'stun' | 'none' };
  series: { minutes: Sample[]; hours: Sample[] };
}
