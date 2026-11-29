/** QR decoding for the "scan the invite" step. jsQR is loaded on demand (lazy chunk); nothing here touches the network. */

/** Pixels in, text out (`null` = no QR code in the frame). */
export type Decoder = (rgba: Uint8ClampedArray, width: number, height: number) => string | null;

export async function loadDecoder(): Promise<Decoder> {
  const mod = (await import('jsqr')) as unknown as { default: (d: Uint8ClampedArray, w: number, h: number, o?: { inversionAttempts?: string }) => { data: string } | null };
  return (rgba, w, h) => mod.default(rgba, w, h, { inversionAttempts: 'dontInvert' })?.data ?? null;
}

/** Longest side of the frame handed to the decoder: small enough for weak phones, large enough for a QR held at arm's length. */
export const SCAN_SIZE = 480;
/** Pause between two decoding attempts (about 7 per second). */
export const SCAN_EVERY_MS = 140;

export function scaled(w: number, h: number, max = SCAN_SIZE): { w: number; h: number } {
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** Maps a getUserMedia failure to the message key shown to the user. */
export function cameraFailure(e: unknown): 'denied' | 'nocam' | 'error' {
  const name = (e as { name?: string } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return 'nocam';
  return 'error';
}
