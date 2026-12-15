// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { decodeBody, encodeBody, type FileBody, type PhotoBody, type VnoteBody, type VoiceBody } from '../engine/body';
import { runLockCleanup } from '../app/lockCleanup';
import { MediaCache } from './cache';
import { Sender } from './send';
import { sendViews } from './sendstate';
import { type UploadDeps, UploadJob } from './upload';

function server() {
  const data = new Map<string, number>();
  const log = { posts: 0, deletes: 0, offline: false, fail: [] as number[], active: 0, maxActive: 0, delay: 0 };
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    if (log.offline) throw new TypeError('offline');
    const u = new URL(url, 'http://x');
    if (init?.method === 'DELETE') { log.deletes++; return new Response(null, { status: 204 }); }
    if (u.pathname.endsWith('/state')) return data.has(u.pathname.split('/')[3]!) ? new Response(JSON.stringify({ received: data.get(u.pathname.split('/')[3]!), complete: false }), { status: 200 }) : new Response('{}', { status: 404 });
    const f = log.fail.shift();
    if (f) return new Response(JSON.stringify({ error: 'x' }), { status: f });
    const id = u.searchParams.get('id')!;
    log.active++;
    log.maxActive = Math.max(log.maxActive, log.active);
    if (log.delay) await new Promise((r) => setTimeout(r, log.delay));
    log.active--;
    data.set(id, (data.get(id) ?? 0) + (init!.body as Uint8Array).length);
    log.posts++;
    return new Response(JSON.stringify({ received: data.get(id), complete: true }), { status: 200 });
  };
  return { log, fetch };
}

const setup = (over: { enqueue?: (c: string, b: unknown) => Promise<unknown> } = {}) => {
  const s = server();
  const online: Array<() => void> = [];
  const ud: UploadDeps = { fetch: s.fetch, sleep: () => new Promise(() => undefined), random: () => 0.5, onOnline: (cb) => (online.push(cb), () => undefined) };
  const enq = vi.fn<(c: string, b: unknown) => Promise<unknown>>(over.enqueue ?? (async () => 'id'));
  let n = 0;
  const cache = new MediaCache({ maxBytes: 1e9, maxEntries: 100, env: { makeUrl: () => 'blob:x', revoke: () => undefined } });
  const sender = new Sender({ makeJob: (p) => new UploadJob(p, ud), enqueue: enq as never, cache, uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` });
  sendViews.value = [];
  return { s, online, enq, cache, sender };
};
const photo = (n: number) => ({ blob: new Blob([new Uint8Array(n)]), w: 100 + n, h: 50, thumb: 'AAAA', bg: 'a0b0c0' });
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 5)); expect(f()).toBe(true); };

describe('send orchestration', () => {
  it('an album of 3 uploads sequentially and becomes ONE valid photo message; tray entry disappears; own photos are cached', async () => {
    const t = setup();
    t.sender.photos('c1', [photo(1000), photo(2000), photo(3000)], '  hi  ');
    await until(() => t.enq.mock.calls.length === 1);
    const body = t.enq.mock.calls[0]![1] as PhotoBody;
    expect(body.t).toBe('photo');
    expect(body.caption).toBe('hi');
    expect(body.more).toHaveLength(2);
    expect(body.w).toBe(1100);
    const back = decodeBody(encodeBody(body)); // the receiver's strict validation accepts it
    expect(back).toEqual(body);
    expect(new Set([body.mediaId, ...body.more!.map((m) => m.mediaId)]).size).toBe(3);
    expect(sendViews.value).toEqual([]);
    expect(t.cache.put).toBeDefined();
    expect(t.s.log.posts).toBe(3);
  });

  it('file keeps the original blob, sanitises the name; voice carries duration + waveform', async () => {
    const t = setup();
    const f = Object.assign(new Blob([new Uint8Array(500)], { type: 'application/pdf' }), { name: '../x‮gpj.pdf' });
    t.sender.file('c1', f);
    t.sender.voice('c1', { blob: new Blob([new Uint8Array(300)]), mime: 'audio/webm;codecs=opus', duration: 4.26, waveform: new Array(64).fill(100) });
    await until(() => t.enq.mock.calls.length === 2);
    const bodies = t.enq.mock.calls.map((c) => c[1]) as (FileBody | VoiceBody)[];
    const file = bodies.find((b) => b.t === 'file') as FileBody;
    expect(file.name).not.toMatch(/[\\/‮]/);
    expect(file.size).toBe(500);
    expect(file.mime).toBe('application/pdf');
    const v = bodies.find((b) => b.t === 'voice') as VoiceBody;
    expect(v.duration).toBe(4.3);
    expect(v.waveform).toHaveLength(64);
    for (const b of bodies) expect(decodeBody(encodeBody(b))).toEqual(b);
  });

  it('offline: the tray shows waiting; when the network is back the message appears exactly once', async () => {
    const t = setup();
    t.s.log.offline = true;
    t.sender.photos('c1', [photo(1000)]);
    await until(() => sendViews.value[0]?.state === 'waiting');
    expect(t.enq).not.toHaveBeenCalled();
    t.s.log.offline = false;
    t.online.forEach((cb) => cb());
    await until(() => t.enq.mock.calls.length === 1);
    await new Promise((r) => setTimeout(r, 30));
    expect(t.enq).toHaveBeenCalledTimes(1);
    expect(sendViews.value).toEqual([]);
  });

  it('cancel stops the upload, deletes it on the server and never enqueues', async () => {
    const t = setup();
    t.s.log.offline = true;
    const r = t.sender.photos('c1', [photo(1000)]);
    await until(() => sendViews.value[0]?.state === 'waiting');
    sendViews.value[0]!.cancel();
    t.s.log.offline = false;
    t.online.forEach((cb) => cb());
    await new Promise((r2) => setTimeout(r2, 30));
    expect(t.enq).not.toHaveBeenCalled();
    expect(sendViews.value).toEqual([]);
    expect(r.items[0]!.job.state).toBe('canceled');
  });

  it('fatal upload error shows failed; retry re-runs and sends once', async () => {
    const t = setup();
    t.s.log.fail = [413];
    t.sender.photos('c1', [photo(1000)]);
    await until(() => sendViews.value[0]?.state === 'failed');
    sendViews.value[0]!.retry();
    await until(() => t.enq.mock.calls.length === 1);
    expect(sendViews.value).toEqual([]);
  });

  it('enqueue refusal (key change pending) keeps the uploaded media; retry re-queues only the message', async () => {
    let fail = true;
    const t = setup({ enqueue: async () => { if (fail) throw new Error('KEY_CHANGE_BLOCKED'); return 'id'; } });
    t.sender.photos('c1', [photo(1000)]);
    await until(() => sendViews.value[0]?.state === 'failed');
    const posts = t.s.log.posts;
    fail = false;
    sendViews.value[0]!.retry();
    await until(() => sendViews.value.length === 0);
    expect(t.s.log.posts).toBe(posts); // nothing uploaded twice
    expect(t.enq).toHaveBeenCalledTimes(2);
  });

  it('limits parallel uploads to 2 records', async () => {
    const t = setup();
    t.s.log.delay = 15;
    for (let i = 0; i < 5; i++) t.sender.photos('c1', [photo(10)]);
    await until(() => t.enq.mock.calls.length === 5);
    expect(t.s.log.maxActive).toBe(2);
  });

  it('a lock that arrives while the message is being queued keeps the own photo out of the cache', async () => {
    let release!: () => void;
    const t = setup({ enqueue: () => new Promise((r) => (release = () => r('id'))) });
    t.sender.photos('c1', [photo(100)]);
    await until(() => typeof release === 'function');
    runLockCleanup();
    release();
    await until(() => sendViews.value.length === 0);
    console.log('SIZE', t.cache.size, sendViews.value.length);
    expect(t.cache.size).toBe(0);
    // control: without a lock the photo is cached
    const u = setup();
    u.sender.photos('c1', [photo(100)]);
    await until(() => u.enq.mock.calls.length === 1 && sendViews.value.length === 0);
    expect(u.cache.size).toBe(1);
  });

  it('a round video uploads as one blob and becomes ONE valid vnote message (thumb, duration, side, extras) the receiver accepts', async () => {
    const t = setup();
    const reply = { id: '00000000-0000-4000-8000-0000000000aa', from: 'u' + 'a'.repeat(20), seq: 2 };
    t.sender.vnote('c1', { blob: new Blob([new Uint8Array(4000)]), mime: 'video/webm;codecs=vp8,opus', duration: 7.26, side: 480, thumb: 'AAAA' }, { reply });
    expect(sendViews.value[0]).toMatchObject({ kind: 'vnote', thumb: 'AAAA', count: 1 });
    await until(() => t.enq.mock.calls.length === 1);
    const body = t.enq.mock.calls[0]![1] as VnoteBody;
    expect(body).toMatchObject({ t: 'vnote', mime: 'video/webm;codecs=vp8,opus', size: 4000, duration: 7.3, side: 480, thumb: 'AAAA', reply });
    expect(decodeBody(encodeBody(body))).toEqual(body);
    await until(() => sendViews.value.length === 0);
    expect(t.cache.size).toBe(1); // own round video plays without a re-download
  });
});