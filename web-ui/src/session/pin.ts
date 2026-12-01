/** App-lock PIN rules: exactly 6 digits; trivial ones are refused when SETTING a PIN (never when unlocking). */
export const PIN_LEN = 6;
export type LockKind = 'passphrase' | 'pin';

const COMMON = new Set(['112233', '123123', '121212', '123321', '159753', '147258', '696969', '000000', '111222', '520520']);

export type PinProblem = 'format' | 'trivial';

export function pinProblem(pin: string): PinProblem | null {
  if (!/^[0-9]{6}$/.test(pin)) return 'format';
  const d = [...pin].map(Number);
  if (d.every((x) => x === d[0])) return 'trivial';
  // ascending or descending run, wrapping 9 -> 0 / 0 -> 9 (123456, 654321, 012345, 987654, 789012 ...)
  for (const step of [1, 9]) if (d.every((x, i) => i === 0 || x === (d[i - 1]! + step) % 10)) return 'trivial';
  if (pin.slice(0, 3) === pin.slice(3)) return 'trivial'; // abcabc
  if (d.every((x, i) => x === d[i % 2])) return 'trivial'; // ababab
  if (COMMON.has(pin)) return 'trivial';
  return null;
}
