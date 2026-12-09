/**
 * Calls e2e: lost signalling must not break a call. The `dropIncoming` engine hook is not reachable from a page, so the same thing is
 * done one layer below: filterWs() (calls.helpers.ts) swallows chosen server -> page `call` frames on the real /ws socket (the app
 * then never sees them, exactly like dropIncoming). The blobs are sealed, so frames are classified by order and size, measured on the
 * real flow: A receives [ringing ~134, accept ~140, answer ~1900, ice ~380-400 ...]; B receives [ring ~130, offer ~2000, ice ...]
 * (the test first asserts that classification so a protocol change fails loudly instead of dropping the wrong frame).
 */
import { pair, test as base, expect } from './fixtures';
import { startCallStack } from './calls.stack';
import { answerButton, connected, dialog, filterWs, hookPcs, ring } from './calls.helpers';
import type { Stack } from './stack';

const test = base.extend<{ udp: Stack; stun: Stack }>({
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
});

const BIG = 1500; // an SDP blob (offer/answer); ringing/accept/ring are < 300. Ice variants drop by index: everything after the SDP frame (ice blobs are 380..2500 B)
type Drop = (f: { blob?: string }, i: number) => boolean;
const len = (f: { blob?: string }) => f.blob?.length ?? 0;

const variants: { name: string; side: 'A' | 'B'; drop: () => Drop; stack?: 'stun' }[] = [
  { name: 'the first offer (callee never sees it)', side: 'B', drop: () => { let n = 0; return (f) => len(f) > BIG && n++ === 0; } },
  { name: 'the first answer (caller never sees it)', side: 'A', drop: () => { let n = 0; return (f) => len(f) > BIG && n++ === 0; } },
  { name: "the callee's first accept (caller never sees it)", side: 'A', drop: () => (f, i) => i === 1 && len(f) < 300 },
  { name: 'every ice frame the caller receives', side: 'A', stack: 'stun', drop: () => (_f, i) => i >= 3 }, // A receives [ringing, accept, answer, then only ice]
  { name: 'every ice frame the callee receives', side: 'B', stack: 'stun', drop: () => (_f, i) => i >= 2 }, // B receives [ring, offer, then only ice]
];

for (const v of variants) {
  test(`dropping ${v.name}: the call still connects within 12 s and does not end failed`, async ({ browser, udp, stun }) => {
    const { a, b } = await pair(browser, v.stack === 'stun' ? stun : udp);
    const drop = v.drop();
    const log = await filterWs((v.side === 'A' ? a : b).ctx, drop);
    // a plain pass-through on the other side only records the frames (the classification below)
    const other = await filterWs((v.side === 'A' ? b : a).ctx, () => false);
    await a.page.reload();
    await b.page.reload();
    await hookPcs(a.page);
    await hookPcs(b.page);
    await ring(a, b);
    const t = Date.now();
    await answerButton(b).click();
    const ms = await connected(a, b, t, 12_000);
    // the variant really dropped something (otherwise it proves nothing)
    expect(log.call.some((c) => c.dropped), 'a frame was dropped').toBe(true);
    expect(other.call.length).toBeGreaterThan(0);
    console.log(`DROP ${v.name}: connected ${ms} ms after Accept; dropped ${log.call.filter((c) => c.dropped).length} of ${log.call.length} frame(s) [${log.call.map((c) => `${c.len}${c.dropped ? 'x' : ''}`).join(',')}]`);
    if (v.stack === 'stun') expect(log.call[v.side === 'A' ? 2 : 1]!.len, 'classification: the frame before the dropped ones is the SDP').toBeGreaterThan(BIG);
    // hang up from the side that drops (its own hangup frame is what the OTHER side receives)
    const [x, y] = v.side === 'A' ? [a, b] : [b, a];
    await dialog(x).getByRole('button', { name: 'End call' }).click();
    await expect(dialog(y)).toHaveCount(0, { timeout: 10_000 });
    await expect(dialog(x)).toHaveCount(0, { timeout: 10_000 });
  });
}
