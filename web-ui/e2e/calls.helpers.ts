/** Shared helpers of the calls e2e specs (*.calls.spec.ts): PeerConnection hooks, stats, WebSocket frame filter, ring/answer flow. */
import { type BrowserContext, type Page } from '@playwright/test';
import { expect, type User } from './fixtures';

/** Records every RTCPeerConnection the page creates so the test can read getStats() / the configuration. Idempotent. */
export async function hookPcs(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __pcs?: RTCPeerConnection[] };
    if (w.__pcs) return;
    w.__pcs = [];
    const Orig = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Orig {
      constructor(cfg?: RTCConfiguration) {
        super(cfg);
        w.__pcs!.push(this);
      }
    };
  });
}

export interface Net {
  bytes: number;
  selectedLocalType: string | null;
  relayProtocol: string | null;
}
/** Inbound RTP bytes of the newest PeerConnection and the selected pair's local candidate. */
export async function net(page: Page): Promise<Net> {
  return page.evaluate(async () => {
    const pc = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs?.at(-1);
    if (!pc) return { bytes: 0, selectedLocalType: null, relayProtocol: null };
    const stats = await pc.getStats();
    let bytes = 0;
    const byId = new Map<string, Record<string, unknown>>();
    let selected: Record<string, unknown> | null = null;
    stats.forEach((r: Record<string, unknown>) => {
      byId.set(r.id as string, r);
      if (r.type === 'inbound-rtp' && typeof r.bytesReceived === 'number') bytes += r.bytesReceived;
      if (r.type === 'candidate-pair' && (r.nominated || r.state === 'succeeded') && r.selected !== false) selected ??= r;
    });
    const local = selected ? byId.get((selected as Record<string, unknown>).localCandidateId as string) : undefined;
    return { bytes, selectedLocalType: (local?.candidateType as string | undefined) ?? null, relayProtocol: (local?.relayProtocol as string | undefined) ?? null };
  });
}

export const dialog = (u: User) => u.page.getByRole('dialog');
export const status = (u: User) => dialog(u).getByRole('status');
export const callButton = (u: User) => u.page.locator('.chat-bar').getByRole('button', { name: 'Voice call' });
export const answerButton = (u: User) => dialog(u).getByRole('button', { name: 'Answer' });
const timer = /^\d+:\d\d$/;

/** A clicks Call; waits for the callee's incoming screen. Returns ms from the click to the incoming screen. */
export async function ring(a: User, b: User): Promise<number> {
  const t0 = Date.now();
  await callButton(a).click();
  await expect(status(b)).toHaveText('Incoming call', { timeout: 15_000 });
  return Date.now() - t0;
}

/** Both sides show the running timer (connected). Returns ms from `from`. */
export async function connected(a: User, b: User, from: number, timeout = 12_000): Promise<number> {
  await expect(status(a)).toHaveText(timer, { timeout });
  await expect(status(b)).toHaveText(timer, { timeout });
  return Date.now() - from;
}

/** Condition wait for inbound audio bytes > 0 on the page; returns ms from `from` (performance clock of the node process). */
export async function firstMediaMs(page: Page, from: number, timeout = 10_000): Promise<number> {
  await expect.poll(async () => (await net(page)).bytes, { timeout, intervals: [25, 50, 100] }).toBeGreaterThan(0);
  return Date.now() - from;
}

export interface FrameLog {
  /** call frames the SERVER sent to the page, in arrival order: dropped or not, with the blob length (the blob is sealed) */
  call: { len: number; dropped: boolean }[];
  /** same for call frames the PAGE sent to the server */
  sent: { len: number }[];
}

/**
 * Sits between the page and the real server on the /ws socket of a context (register it before the page connects, or reload).
 * `drop(frame, index)` is asked for every server -> page text frame; returning true swallows it (the exact thing the
 * engine's `dropIncoming` test hook does, but outside the app, so no product hook is needed). Sealed `call` blobs hide the signal type,
 * so tests classify by order and size (see the specs).
 */
export async function filterWs(ctx: BrowserContext, drop: (f: { t: string; blob?: string }, nCall: number) => boolean): Promise<FrameLog> {
  const log: FrameLog = { call: [], sent: [] };
  let nCall = 0;
  await ctx.routeWebSocket(/\/ws/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => {
      if (typeof m === 'string') {
        try {
          const f = JSON.parse(m) as { t?: string; blob?: string };
          if (f.t === 'call') log.sent.push({ len: f.blob?.length ?? 0 });
        } catch {
          /* not JSON */
        }
      }
      server.send(m);
    });
    server.onMessage((m) => {
      if (typeof m === 'string') {
        try {
          const f = JSON.parse(m) as { t?: string; blob?: string };
          if (f.t === 'call') {
            const i = nCall++;
            const d = drop({ t: 'call', blob: f.blob }, i);
            log.call.push({ len: f.blob?.length ?? 0, dropped: d });
            if (d) return;
          }
        } catch {
          /* not JSON: forward */
        }
      }
      ws.send(m);
    });
    ws.onClose((code, reason) => void server.close({ code, reason }));
    server.onClose((code, reason) => void ws.close({ code, reason }));
  });
  return log;
}
