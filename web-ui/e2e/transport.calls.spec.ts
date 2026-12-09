/** Calls e2e: transport ladder. Real coturn; the selected candidate pair's relayProtocol (getStats) shows which transport carried the media. Chromium only (trusts the throwaway CA via ignore-certificate-errors). */
import { pair, test as base, expect } from './fixtures';
import { startCallStack } from './calls.stack';
import { answerButton, connected, dialog, hookPcs, net, ring } from './calls.helpers';
import type { Stack } from './stack';

const test = base.extend<{ ladder: Stack; tcp: Stack }>({
  // eslint-disable-next-line no-empty-pattern
  ladder: async ({}, use) => {
    const s = await startCallStack('ladder');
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

for (const [name, want] of [['ladder', 'tls'], ['tcp', 'tcp']] as const) {
  test(`${name === 'ladder' ? 'TURN_URLS = a dead UDP port + turns: only' : 'TURN_URLS = turn:...?transport=tcp only'}: the call connects over ${want}`, async ({ browser, ladder, tcp, browserName }) => {
    test.skip(browserName !== 'chromium', 'relayProtocol in getStats and trusting the throwaway CA: Chromium only');
    const { a, b } = await pair(browser, name === 'ladder' ? ladder : tcp);
    await hookPcs(a.page);
    await hookPcs(b.page);
    await ring(a, b);
    const t = Date.now();
    await answerButton(b).click();
    const ms = await connected(a, b, t, 20_000);
    for (const u of [a, b]) {
      await expect.poll(async () => (await net(u.page)).bytes, { timeout: 15_000 }).toBeGreaterThan(0);
      const n = await net(u.page);
      expect(n.selectedLocalType).toBe('relay');
      expect(n.relayProtocol).toBe(want);
    }
    console.log(`TRANSPORT ${name}: connected ${ms} ms after Accept, relayProtocol=${(await net(a.page)).relayProtocol}`);
    await dialog(a).getByRole('button', { name: 'End call' }).click();
    await expect(dialog(b)).toHaveCount(0, { timeout: 10_000 });
  });
}
