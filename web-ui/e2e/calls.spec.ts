/** S7 calls e2e: two browser contexts, the real Go server and a REAL coturn container (see calls.globalSetup.ts). */
import { execFileSync } from 'node:child_process';
import { type Page } from '@playwright/test';
import { createInvite, expect, openSettingsFromMenu, pair, test as base, type User } from './fixtures';
import { startCallStack } from './calls.stack';
import { denyMicrophone } from './denyMic';
import { watchText } from './observe';
import type { Stack } from './stack';

const test = base.extend<{ udp: Stack; tcp: Stack; tls: Stack; dead: Stack; stun: Stack }>({
  // eslint-disable-next-line no-empty-pattern
  stun: async ({}, use) => {
    const s = await startCallStack('stun');
    await use(s);
    await s.stop();
  },
  // eslint-disable-next-line no-empty-pattern
  udp: async ({}, use) => {
    const s = await startCallStack('udp');
    await use(s);
    await s.stop();
  },
  // eslint-disable-next-line no-empty-pattern
  dead: async ({}, use) => {
    const s = await startCallStack('dead');
    await use(s);
    await s.stop();
  },
  // eslint-disable-next-line no-empty-pattern
  tls: async ({}, use) => {
    const s = await startCallStack('tls');
    await use(s);
    await s.stop();
  },
  // eslint-disable-next-line no-empty-pattern
  tcp: async ({}, use) => {
    const s = await startCallStack('tcp');
    await use(s);
    await s.stop();
  },
});

/** Records every RTCPeerConnection the page creates so the test can read getStats() / the configuration. */
async function hookPcs(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __pcs?: RTCPeerConnection[] };
    if (w.__pcs) return;
    w.__pcs = [];
    const Orig = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Orig {
      constructor(cfg?: RTCConfiguration) {
        super(cfg);
        (this as unknown as { __urls: string[] }).__urls = (cfg?.iceServers ?? []).flatMap((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]));
        w.__pcs!.push(this);
      }
    };
  });
}

interface Net {
  bytes: number;
  policy: string;
  selectedLocalType: string | null;
  relayProtocol: string | null;
  selectedPairBytesSent: number;
  senderEnabled: boolean | null;
  iceUrls: string[];
}
async function net(page: Page): Promise<Net> {
  return page.evaluate(async () => {
    const pc = (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs.at(-1)!;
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
    const audio = pc.getSenders().find((s) => s.track?.kind === 'audio');
    return {
      bytes,
      policy: pc.getConfiguration().iceTransportPolicy ?? 'all',
      selectedLocalType: (local?.candidateType as string | undefined) ?? null,
      relayProtocol: (local?.relayProtocol as string | undefined) ?? null,
      selectedPairBytesSent: ((selected as Record<string, unknown> | null)?.bytesSent as number | undefined) ?? 0,
      iceUrls: ((pc as unknown as { __urls?: string[] }).__urls ?? []),
      senderEnabled: audio?.track ? audio.track.enabled : null,
    };
  });
}

const dialog = (u: User) => u.page.getByRole('dialog');
const status = (u: User) => dialog(u).getByRole('status');
const call = (u: User, name: 'Voice call' | 'Video call') => u.page.locator('.chat-bar').getByRole('button', { name });

async function ring(a: User, b: User, kind: 'Voice call' | 'Video call' = 'Voice call'): Promise<void> {
  await call(a, kind).click();
  await expect(status(a)).toHaveText('Calling…');
  await expect(status(b)).toHaveText(kind === 'Video call' ? 'Incoming video call' : 'Incoming call');
}

async function answer(a: User, b: User): Promise<void> {
  await dialog(b).getByRole('button', { name: 'Answer' }).click();
  await expect(status(a)).toHaveText(/^\d+:\d\d$/, { timeout: 30_000 });
  await expect(status(b)).toHaveText(/^\d+:\d\d$/, { timeout: 30_000 });
}

test.describe('calls through a real coturn (fake media devices on Chromium, synthetic streams on WebKit/Firefox)', () => {
  for (const transport of ['udp', 'tcp'] as const) {
    test(`voice call over TURN/${transport.toUpperCase()}: connects relay-only, bytes flow, mute, hang up ends both`, async ({ browser, udp, tcp }) => {
      const stack = transport === 'udp' ? udp : tcp;
      const { a, b } = await pair(browser, stack);
      // B is on another screen when the call arrives: the incoming screen still takes over
      await openSettingsFromMenu(b.page);
      await expect(b.page).toHaveURL(/settings/);
      await hookPcs(a.page);
      await hookPcs(b.page);
      await ring(a, b);
      await answer(a, b);

      for (const u of [a, b]) {
        const n1 = await net(u.page);
        expect(n1.policy).toBe('relay');
        expect(n1.selectedLocalType).toBe('relay');
        await expect.poll(async () => (await net(u.page)).bytes, { timeout: 15_000 }).toBeGreaterThan(n1.bytes);
      }

      await dialog(a).getByRole('button', { name: 'Mute' }).click();
      await expect(dialog(a).getByRole('button', { name: 'Unmute' })).toHaveAttribute('aria-pressed', 'true');
      expect((await net(a.page)).senderEnabled).toBe(false);
      await dialog(a).getByRole('button', { name: 'Unmute' }).click();
      expect((await net(a.page)).senderEnabled).toBe(true);

      await a.page.waitForTimeout(2500); // a measurable duration for the history entry
      await dialog(b).getByRole('button', { name: 'End call' }).click();
      await expect(dialog(a)).toHaveCount(0, { timeout: 10_000 });
      await expect(dialog(b)).toHaveCount(0);
      // history: a call entry with a duration on both sides (B left the chat for Settings: back to it)
      await b.page.goBack();
      await expect(b.page.locator('.call-bubble').last()).toContainText(/Voice call · \d+:\d\d/);
      await expect(a.page.locator('.call-bubble').last()).toContainText(/Voice call · \d+:\d\d/);
    });
  }

  test('TURNS: a call relayed over TLS/TCP on a non-443 port (throwaway local CA): relay candidate over tls, bytes flow', async ({ browser, tls, browserName }) => {
    test.skip(browserName !== 'chromium', 'WebKit and Firefox cannot be told to trust the throwaway CA of this test (no ignore-certificate-errors for TURN); the certificate chain itself is verified with openssl in calls.globalSetup.ts');
    const { a, b } = await pair(browser, tls);
    await hookPcs(a.page);
    await hookPcs(b.page);
    await ring(a, b);
    await answer(a, b);
    const port = process.env.E2E_TURN_TLS_PORT!;
    expect(Number(port)).not.toBe(443);
    for (const u of [a, b]) {
      const n1 = await net(u.page);
      // the only configured server is turns:<non-443 port>, and the policy forbids anything but relay: the media can only flow via TLS
      expect(n1.iceUrls).toEqual([`turns:127.0.0.1:${port}?transport=tcp`]);
      expect(n1.policy).toBe('relay');
      expect(n1.selectedLocalType).toBe('relay');
      if (n1.relayProtocol !== null) expect(n1.relayProtocol).toBe('tls'); // not exposed by every engine
      await expect.poll(async () => (await net(u.page)).bytes, { timeout: 15_000 }).toBeGreaterThan(n1.bytes);
    }
    test.info().annotations.push({ type: 'relayProtocol', description: String((await net(a.page)).relayProtocol) });
    await dialog(a).getByRole('button', { name: 'End call' }).click();
    await expect(dialog(b)).toHaveCount(0, { timeout: 10_000 });
  });

  test('TURN configured but unreachable (e.g. tunnel mode without a reachable coturn): the call ends calmly with "Connection lost", chat keeps working', async ({ browser, dead }) => {
    test.setTimeout(120_000);
    const { a, b } = await pair(browser, dead);
    // ADR-008: with the default "Direct connection fallback" ON this call would now connect directly after 12 s (fallback.calls.spec.ts).
    // This test is about the relay-only outcome, so both users opt out.
    for (const u of [a, b]) await u.page.evaluate(() => localStorage.setItem('calls.fallback', '0'));
    await ring(a, b);
    await dialog(b).getByRole('button', { name: 'Answer' }).click();
    // WebKit may skip the short 'Connection lost' line and go straight to 'Call ended'; both are calm end states.
    await expect(status(a)).toHaveText(/Connection lost|Call ended/, { timeout: 75_000 });
    await expect(dialog(a)).toHaveCount(0, { timeout: 15_000 });
    await expect(dialog(b)).toHaveCount(0, { timeout: 30_000 });
    await a.page.getByRole('textbox', { name: 'Message' }).fill('still works');
    await a.page.keyboard.press('Enter');
    await expect(b.page.locator('.msg .text').last()).toHaveText('still works');
  });

  test('calls without TURN (STUN_URLS only, no TURN_SECRET): buttons shown, connects through host candidates, bytes flow, settings show the read-only line', async ({ browser, stun, browserName }) => {
    test.skip(browserName !== 'chromium', 'host candidates on loopback: Chromium only (like the other call tests that need local ICE tuning)');
    const { a, b } = await pair(browser, stun);
    // the server answers in STUN-only mode: no credentials, direct flag, the operator's STUN url only
    const r = await a.page.evaluate(async () => (await fetch('/api/turn')).json() as Promise<Record<string, unknown>>);
    expect(r).toMatchObject({ urls: ['stun:127.0.0.1:9'], username: '', password: '', ttl: 3600, direct: true });
    await hookPcs(a.page);
    await hookPcs(b.page);
    await ring(a, b); // the call buttons are visible although there is no TURN
    await answer(a, b);
    for (const u of [a, b]) {
      const n1 = await net(u.page);
      expect(n1.iceUrls).toEqual(['stun:127.0.0.1:9']);
      expect(n1.policy).toBe('all');
      expect(n1.selectedLocalType).toBe('host');
      await expect.poll(async () => (await net(u.page)).bytes, { timeout: 15_000 }).toBeGreaterThan(n1.bytes);
    }
    await dialog(a).getByRole('button', { name: 'End call' }).click();
    await expect(dialog(b)).toHaveCount(0, { timeout: 10_000 });
    await openSettingsFromMenu(a.page);
    await expect(a.page.getByText('Calls connect directly: the other person can see your IP address.')).toBeVisible();
    await expect(a.page.getByLabel('Direct connection')).toHaveCount(0);
  });

  test('video call: remote video renders and bytes flow', async ({ browser, udp }) => {
    const { a, b } = await pair(browser, udp);
    await hookPcs(a.page);
    await hookPcs(b.page);
    await ring(a, b, 'Video call');
    await answer(a, b);
    await expect.poll(() => a.page.evaluate(() => (document.querySelector('.call-remote') as HTMLVideoElement).videoWidth), { timeout: 20_000 }).toBeGreaterThan(0);
    await expect.poll(() => b.page.evaluate(() => (document.querySelector('.call-remote') as HTMLVideoElement).videoWidth), { timeout: 20_000 }).toBeGreaterThan(0);
    await dialog(a).getByRole('button', { name: 'Camera off' }).click();
    await expect(dialog(a).getByRole('button', { name: 'Camera on' })).toBeVisible();
    await dialog(a).getByRole('button', { name: 'End call' }).click();
    await expect(dialog(b)).toHaveCount(0, { timeout: 10_000 });
  });

  test('decline: caller sees "Declined", history shows it on both sides', async ({ browser, udp }) => {
    const { a, b } = await pair(browser, udp);
    await ring(a, b);
    await dialog(b).getByRole('button', { name: 'Decline' }).click();
    await expect(status(a)).toHaveText('Declined');
    await expect(dialog(a)).toHaveCount(0, { timeout: 10_000 });
    await expect(a.page.locator('.call-bubble').last()).toContainText('Declined');
    await expect(b.page.locator('.call-bubble').last()).toContainText('Declined');
  });

  test('Back / Escape minimize a call instead of ending it: sound and media keep flowing, a green banner returns to the call, only End call hangs up', async ({ browser, udp }) => {
    const { a, b } = await pair(browser, udp);
    await hookPcs(a.page);
    await hookPcs(b.page);
    const banner = (u: User) => u.page.locator('.app-banner');
    const audio = (u: User) =>
      u.page.evaluate(() => {
        const el = document.querySelector('audio[data-call-audio]') as HTMLAudioElement | null;
        return el ? { paused: el.paused, t: el.currentTime, live: !!(el.srcObject as MediaStream | null)?.active } : null;
      });

    // ringing: Back on the incoming screen keeps ringing (no decline), the banner offers the call
    await ring(a, b);
    await b.page.goBack();
    await expect(dialog(b)).toHaveCount(0);
    await expect(banner(b)).toHaveText('Incoming call');
    await expect(status(a)).toHaveText('Ringing…'); // the callee's `ringing` ack (ADR-006) turns "Calling…" into "Ringing…"
    await banner(b).click();
    await expect(dialog(b)).toBeVisible();
    await answer(a, b);

    // sound is continuous across minimize and reopen
    await expect.poll(async () => (await audio(b))?.t ?? 0, { timeout: 15_000 }).toBeGreaterThan(0);
    const before = await audio(b);
    expect(before).toMatchObject({ paused: false, live: true });
    await b.page.goBack();
    await expect(dialog(b)).toHaveCount(0);
    await expect(banner(b)).toHaveText(/^Call in progress · \d+:\d\d$/);
    await expect(banner(b)).toHaveCSS('background-color', 'rgb(22, 122, 60)');
    // the app content starts below the banner (nothing is hidden under it)
    const bh = (await banner(b).boundingBox())!.height;
    expect((await b.page.locator('.app').boundingBox())!.y).toBeGreaterThanOrEqual(bh - 1);
    const n1 = await net(b.page);
    await expect.poll(async () => (await net(b.page)).bytes, { timeout: 15_000 }).toBeGreaterThan(n1.bytes);
    await expect.poll(async () => (await audio(b))?.t ?? 0, { timeout: 15_000 }).toBeGreaterThan(before!.t + 0.5);
    expect(await audio(b)).toMatchObject({ paused: false, live: true });
    await expect(status(a)).toHaveText(/^\d+:\d\d$/); // the caller still has a running call: nobody hung up

    await banner(b).click();
    await expect(dialog(b)).toBeVisible();
    await expect(banner(b)).toHaveCount(0);
    expect(await audio(b)).toMatchObject({ paused: false, live: true });
    await expect.poll(async () => (await audio(b))?.t ?? 0, { timeout: 15_000 }).toBeGreaterThan(before!.t + 0.5);

    // Escape minimizes too; the banner is keyboard-operable
    await b.page.keyboard.press('Escape');
    await expect(dialog(b)).toHaveCount(0);
    await banner(b).focus();
    await b.page.keyboard.press('Enter');
    await expect(dialog(b)).toBeVisible();

    // only the red button ends it: everything is released, the banner is gone
    await dialog(b).getByRole('button', { name: 'End call' }).click();
    await expect(dialog(a)).toHaveCount(0, { timeout: 10_000 });
    await expect(dialog(b)).toHaveCount(0);
    await expect(banner(b)).toHaveCount(0);
    await expect(b.page.locator('audio[data-call-audio]')).toHaveCount(0);
    expect(await b.page.evaluate(() => (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs.at(-1)!.connectionState)).toBe('closed');
  });

  test('nobody answers for 45 s: "No answer" for the caller, "Missed call" for the callee', async ({ browser, udp }) => {
    test.setTimeout(150_000);
    const { a, b } = await pair(browser, udp);
    await ring(a, b);
    await a.page.bringToFront();
    await expect(status(a)).toHaveText('No answer', { timeout: 60_000 });
    await expect(dialog(b)).toHaveCount(0, { timeout: 10_000 });
    await expect(a.page.locator('.call-bubble').last()).toContainText('No answer');
    await expect(b.page.locator('.call-bubble').last()).toContainText('Missed call');
  });

  test('callee is offline when the call starts and opens the app within 45 s: the incoming screen shows and the call connects', async ({ browser, udp }) => {
    const { a, b } = await pair(browser, udp);
    await hookPcs(a.page);
    await b.page.close(); // callee offline: no websocket
    await call(a, 'Voice call').click();
    await expect(status(a)).toHaveText('Calling…');
    await a.page.waitForTimeout(3000);
    const page = await b.ctx.newPage(); // opened from a push: catch-up delivers the stored call message
    b.page = page;
    await page.goto('/');
    await hookPcs(page);
    await expect(status(b)).toHaveText('Incoming call', { timeout: 30_000 });
    await hookPcs(page);
    await answer(a, b);
    const n1 = await net(page);
    await expect.poll(async () => (await net(page)).bytes, { timeout: 15_000 }).toBeGreaterThan(n1.bytes);
    await dialog(a).getByRole('button', { name: 'End call' }).click();
    await expect(dialog(b)).toHaveCount(0, { timeout: 10_000 });
  });

  test('a tampered signalling blob never connects', async ({ browser, udp }) => {
    const { a, b } = await pair(browser, udp);
    // B's websocket: every relayed call frame from the server gets one character of its sealed blob flipped
    await b.ctx.routeWebSocket(/\/ws/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => server.send(m));
      server.onMessage((m) => {
        if (typeof m === 'string' && m.includes('"t":"call"')) {
          const f = JSON.parse(m) as { blob: string };
          const i = 40;
          f.blob = f.blob.slice(0, i) + (f.blob[i] === 'A' ? 'B' : 'A') + f.blob.slice(i + 1);
          ws.send(JSON.stringify(f));
        } else ws.send(m);
      });
      ws.onClose(() => void server.close());
    });
    await b.page.reload(); // reconnect through the tampering route
    await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await hookPcs(a.page);
    await hookPcs(b.page);
    await ring(a, b);
    await dialog(b).getByRole('button', { name: 'Answer' }).click();
    await expect(status(a)).toHaveText('Connecting…');
    await expect(status(b)).toHaveText('Connecting…');
    await b.page.waitForTimeout(8000);
    await expect(status(a)).toHaveText('Connecting…');
    await expect(status(b)).toHaveText('Connecting…');
    expect((await net(b.page)).bytes).toBe(0);
    await dialog(a).getByRole('button', { name: 'End call' }).click();
  });
});

test.describe('call UI (all browsers)', () => {
  test('a refused microphone shows one calm line, sends no call message, and the call screen closes', async ({ browser, udp }) => {
    const { a, b } = await pair(browser, udp);
    await denyMicrophone(a.page); // now, for any reload, and on the prototype (see denyMic.ts)
    // this screen closes itself after about 600 ms: observe the line instead of polling for it (a slow machine can poll past it)
    const shown = await watchText(a.page, '[role="dialog"] [role="status"]', 'Allow the microphone to call');
    await call(a, 'Voice call').click();
    await expect.poll(shown).toBe(1);
    await expect(dialog(a)).toHaveCount(0, { timeout: 10_000 });
    await expect(a.page.locator('.call-bubble')).toHaveCount(0);
    await expect(dialog(b)).toHaveCount(0);
  });

  test('call buttons exist in a direct chat and not in a group', async ({ browser, udp }) => {
    const { a } = await pair(browser, udp);
    await expect(call(a, 'Voice call')).toBeVisible();
    await expect(call(a, 'Video call')).toBeVisible();
    await createInvite(a, 'group', 'Team');
    await expect(a.page.locator('.chat-bar')).toContainText('Team');
    await expect(a.page.locator('.chat-bar').getByRole('button', { name: /call/i })).toHaveCount(0);
  });
});

/** UDP sockets coturn holds in its relay range right now (every allocation = one relay port), read from /proc/net/udp of the container. */
function relayPortsInUse(): number {
  const lo = 49160;
  const hi = 49359; // calls.globalSetup.ts
  const txt = execFileSync('docker', ['exec', process.env.E2E_TURN_CONTAINER!, 'cat', '/proc/net/udp'], { encoding: 'utf8' });
  const ports = new Set<number>();
  for (const line of txt.trim().split('\n').slice(1)) {
    const port = parseInt((line.trim().split(/\s+/)[1] ?? '').split(':')[1] ?? '', 16);
    if (port >= lo && port <= hi) ports.add(port);
  }
  return ports.size;
}

test.describe('relay port capacity (measures what docs/CALLS.md states)', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'one engine is enough for the measurement');

  test('simultaneous calls: relay ports per call with the default 3 TURN urls', async ({ browser }, info) => {
    const n = Number(process.env.E2E_PORTS_N ?? 3);
    test.setTimeout(60_000 + n * 60_000);
    const stacks: Stack[] = [];
    const calls: { a: User; b: User }[] = [];
    try {
      const base = relayPortsInUse();
      const curve: number[] = [];
      for (let i = 0; i < n; i++) {
        const stack = await startCallStack((process.env.E2E_PORTS_KIND as 'all' | 'udp' | 'tcp' | 'tls') ?? 'all');
        stacks.push(stack);
        const p = await pair(browser, stack);
        calls.push(p);
        await hookPcs(p.a.page);
        await hookPcs(p.b.page);
        await ring(p.a, p.b, process.env.E2E_PORTS_VIDEO ? 'Video call' : 'Voice call');
        await answer(p.a, p.b);
        await expect.poll(async () => (await net(p.a.page)).bytes, { timeout: 15_000 }).toBeGreaterThan(0);
        await p.a.page.waitForTimeout(1500); // late allocations / candidate gathering settle
        curve.push(relayPortsInUse() - base);
        if (i === 0) {
          const cands = await p.a.page.evaluate(async () => {
            const pc = (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs.at(-1)!;
            const out: string[] = [];
            (await pc.getStats()).forEach((r: Record<string, unknown>) => {
              if (r.type === 'local-candidate' && r.candidateType === 'relay') out.push(`${String(r.relayProtocol)}/${String(r.protocol)}@${String(r.networkType ?? '?')}`);
            });
            return out;
          });
          console.log(`relay local candidates of caller A: ${cands.length} [${cands.join(' ')}]`);
        }
      }
      info.annotations.push({ type: 'relay ports after 1..N calls', description: curve.join(', ') });
      console.log(`RELAY PORTS after 1..${n} simultaneous calls: ${curve.join(', ')} (idle baseline ${base})`);
      const perCall = curve[0]!;
      expect(perCall).toBeGreaterThan(0);
      expect(curve.at(-1)).toBe(perCall * n); // linear: no hidden per-call growth
      for (const { a } of calls) await dialog(a).getByRole('button', { name: 'End call' }).click();
      await expect.poll(relayPortsInUse, { timeout: 20_000 }).toBe(base); // every port is released when the calls end
    } finally {
      for (const s of stacks) await s.stop();
    }
  });
});

test.describe('ghost rings (caller liveness)', () => {
  test('the caller cancels while the callee is offline: the callee, back online within 20 s, does not ring for the dead call', async ({ browser, udp }) => {
    test.setTimeout(150_000);
    const { a, b } = await pair(browser, udp);
    await b.ctx.setOffline(true);
    b.net.off(); // WebKit keeps an already open WebSocket alive under setOffline
    await call(a, 'Voice call').click();
    await expect(status(a)).toHaveText('Calling…');
    await dialog(a).getByRole('button', { name: 'End call' }).click(); // the cancel frame is dropped: the callee is not connected
    await expect(dialog(a)).toHaveCount(0, { timeout: 10_000 });
    await b.ctx.setOffline(false);
    b.net.on();
    await b.page.evaluate(() => dispatchEvent(new Event('online')));
    // the stored invite is still fresh, but no caller heartbeat arrives: the ring ends as missed 15 s after it started (not after 45 s)
    await expect(b.page.locator('.call-bubble').last()).toContainText('Missed call', { timeout: 25_000 });
    await expect(dialog(b)).toHaveCount(0);
  });

  test('an old caller (invite without hb, a single ring frame) still rings the callee for longer than the 15 s liveness window', async ({ browser, udp }) => {
    test.setTimeout(120_000);
    const { a, b } = await pair(browser, udp);
    // behave like a client from before this change: no `hb` in the stored invite, and only the first call frame (the ring) is sent
    await a.ctx.addInitScript(() => {
      const stringify = JSON.stringify;
      JSON.stringify = function (this: unknown, ...args: Parameters<typeof JSON.stringify>) {
        const s = stringify.apply(this, args);
        return typeof s === 'string' && s.includes('"t":"call"') ? s.replace(',"hb":1', '') : s;
      } as typeof JSON.stringify;
    });
    let callFrames = 0;
    await a.ctx.routeWebSocket(/\/ws/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => {
        if (typeof m === 'string' && m.includes('"t":"call"') && callFrames++ > 0) return;
        server.send(m);
      });
      server.onMessage((m) => ws.send(m));
      ws.onClose(() => void server.close());
    });
    await a.page.reload();
    await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await ring(a, b);
    const until = Date.now() + 18_000; // an observation window: the screen must stay for the whole of it
    while (Date.now() < until) {
      await expect(status(b)).toHaveText('Incoming call');
      await b.page.waitForTimeout(500);
    }
    await dialog(b).getByRole('button', { name: 'Decline' }).click();
    await expect(dialog(b)).toHaveCount(0, { timeout: 10_000 });
  });
});
