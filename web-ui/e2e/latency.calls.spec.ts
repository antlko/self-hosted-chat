/**
 * Calls e2e: accept-to-media and call-to-ring latency over a real coturn (compose-default ladder: turns + udp + tcp). Numbers are
 * printed, bounds are generous. The callee rate-limits rings (manager.ts MAX_RINGS_PER_MIN = 3 per caller per minute, by design),
 * so the N runs use a fresh stack + user pair for every 3 calls instead of waiting a minute between calls.
 */
import { closeContexts, expect, pair, test } from './fixtures';
import { startCallStack } from './calls.stack';
import { answerButton, callButton, connected, dialog, firstMediaMs, hookPcs, ring } from './calls.helpers';

const pct = (xs: number[], p: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!;
};

test('accept-to-media and call-to-ring latency, N=10 (prints p50/p95; media <= 10 s, ring <= 5 s)', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'timing is measured on Chromium (fake devices, getStats inbound-rtp)');
  test.setTimeout(300_000);
  const N = Number(process.env.E2E_CALLS_N ?? 10);
  const ringMs: number[] = [];
  const mediaB: number[] = [];
  const mediaA: number[] = [];
  const timerMs: number[] = [];
  while (ringMs.length < N) {
    const stack = await startCallStack('all');
    try {
      const { a, b } = await pair(browser, stack);
      await hookPcs(a.page);
      await hookPcs(b.page);
      for (let k = 0; k < 3 && ringMs.length < N; k++) {
        ringMs.push(await ring(a, b));
        const t = Date.now();
        await answerButton(b).click();
        // both polls run from the same Accept click
        const [mb, ma] = await Promise.all([firstMediaMs(b.page, t), firstMediaMs(a.page, t)]);
        mediaB.push(mb);
        mediaA.push(ma);
        timerMs.push(await connected(a, b, t));
        await dialog(a).getByRole('button', { name: 'End call' }).click();
        await expect(dialog(a)).toHaveCount(0, { timeout: 10_000 });
        await expect(dialog(b)).toHaveCount(0, { timeout: 10_000 });
        await expect(callButton(a)).toBeVisible();
      }
    } finally {
      await closeContexts();
      await stack.stop();
    }
  }
  const line = (name: string, xs: number[]) => `${name}: p50 ${pct(xs, 50)} ms, p95 ${pct(xs, 95)} ms, max ${Math.max(...xs)} ms (n=${xs.length}) [${xs.join(',')}]`;
  const report = [line('call click -> callee incoming screen', ringMs), line('accept click -> first inbound audio byte, callee', mediaB), line('accept click -> first inbound audio byte, caller', mediaA), line('accept click -> both timers running', timerMs)].join('\n');
  console.log(`CALL LATENCY ${new Date().toISOString().slice(0, 10)}\n${report}`);
  test.info().annotations.push({ type: 'latency', description: report });
  expect(Math.max(...ringMs)).toBeLessThanOrEqual(5_000);
  expect(Math.max(...mediaA, ...mediaB)).toBeLessThanOrEqual(10_000);
});
