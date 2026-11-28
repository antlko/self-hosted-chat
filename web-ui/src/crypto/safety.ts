import { ascii, concat, expectLen } from './bytes';
import { guard } from './errors';
import { sha512 } from './primitives';

function cmp(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

/** 60 digits: 12 groups of 5 separated by single spaces. Symmetric in (fpA, fpB). */
export async function safetyNumber(fpA: Uint8Array, fpB: Uint8Array): Promise<string> {
  return guard(async () => {
    expectLen(fpA, 32, 'fingerprint');
    expectLen(fpB, 32, 'fingerprint');
    const [lo, hi] = cmp(fpA, fpB) <= 0 ? [fpA, fpB] : [fpB, fpA];
    const h = await sha512(concat(ascii('sn-v1'), lo, hi));
    const groups: string[] = [];
    for (let i = 0; i < 6; i++) {
      let v = 0;
      for (let j = 0; j < 5; j++) v = v * 256 + h[i * 5 + j]!; // < 2^40, exact in a double
      const d = String(v % 1e10).padStart(10, '0');
      groups.push(d.slice(0, 5), d.slice(5));
    }
    return groups.join(' ');
  });
}

/** QR payload: "sn1:" + 60 digits without spaces. Compare with the peer's payload in constant time. */
export async function safetyQrPayload(fpA: Uint8Array, fpB: Uint8Array): Promise<string> {
  return 'sn1:' + (await safetyNumber(fpA, fpB)).replace(/ /g, '');
}
