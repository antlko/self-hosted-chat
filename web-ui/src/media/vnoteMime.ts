/**
 * Round-video container choice (ADR-015). Tiny and dependency free on purpose: the mic button (initial chunk) uses it to decide whether the camera
 * mode exists at all, while the recorder itself (media/vnote.ts) loads lazily.
 */
// mp4/H.264+AAC first: plays everywhere (iOS included). webm only where mp4 recording is missing (Firefox, older Chromium).
export const VIDEO_CANDIDATES: readonly string[] = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm'];

/** First recordable video container, '' when the browser can record none (then the camera mode is not offered). `skip` = containers that failed to start. */
export function pickVideoMime(isTypeSupported: ((t: string) => boolean) | undefined, skip: readonly string[] = []): string {
  if (!isTypeSupported) return '';
  for (const m of VIDEO_CANDIDATES) {
    if (skip.includes(m)) continue;
    try {
      if (isTypeSupported(m)) return m;
    } catch {
      /* some engines throw on odd strings */
    }
  }
  return '';
}
