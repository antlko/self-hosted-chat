// @vitest-environment node
import { it } from 'vitest';
import { makePair, open, seal } from './fixtures.test-util';

it('perf sanity: seal+open 1000 small messages (informational)', async () => {
  const p = await makePair();
  const pt = new TextEncoder().encode('{"v":1,"t":"text","body":"hello"}');
  const t0 = performance.now();
  for (let i = 0; i < 1000; i++) await open(p, await seal(p, pt));
  console.log(`PERF seal+open x1000: ${Math.round(performance.now() - t0)} ms`);
}, 120_000);
