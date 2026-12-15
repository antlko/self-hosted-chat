/**
 * What the mic button does on a hold: record a voice message ('mic') or a round video ('cam'). Remembered in localStorage. Eager and tiny (the mic
 * button is in the initial chunk); the recorders are lazy. Nothing here opens a device: `cameraAvailable` only looks at what the browser can record
 * and, when it answers without a prompt, at the device list.
 */
import { signal } from '@preact/signals';
import { lsGet, lsSet } from '../../app/storage';
import { pickVideoMime } from '../../media/vnoteMime';

export type RecMode = 'mic' | 'cam';
export const MODE_KEY = 'chat.rec.mode';
const HINT_KEY = 'chat.rec.hinted';

/** Can this browser record video at all (getUserMedia + a MediaRecorder container we can send)? No device is touched. */
export function videoRecordable(): boolean {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return false;
  return pickVideoMime(MediaRecorder.isTypeSupported?.bind(MediaRecorder)) !== '';
}

/** false while the device list is known to hold no camera (enumerateDevices never opens one and never prompts); unknown = true. */
export const cameraPresent = signal(true);
export const cameraAvailable = (): boolean => videoRecordable() && cameraPresent.value;

/** Starts watching the device list; returns the stop function. */
export function watchCameras(): () => void {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!md?.enumerateDevices) return () => undefined;
  let live = true;
  const look = () =>
    md
      .enumerateDevices()
      .then((l) => {
        if (live) cameraPresent.value = l.length === 0 || l.some((d) => d.kind === 'videoinput'); // an empty list = unknown (Safari before permission)
      })
      .catch(() => undefined);
  void look();
  md.addEventListener?.('devicechange', look);
  return () => {
    live = false;
    md.removeEventListener?.('devicechange', look);
  };
}

const read = (): RecMode => (lsGet(MODE_KEY) === 'cam' ? 'cam' : 'mic');
export const recMode = signal<RecMode>(read());

/** The mode the button really uses: 'cam' only where a camera mode exists (a remembered 'cam' falls back to the microphone). */
export const effectiveMode = (): RecMode => (recMode.value === 'cam' && cameraAvailable() ? 'cam' : 'mic');

/** A tap: mic <-> camera. Returns the new mode (unchanged where there is no camera mode). */
export function toggleMode(): RecMode {
  const next: RecMode = effectiveMode() === 'mic' && cameraAvailable() ? 'cam' : 'mic';
  recMode.value = next;
  lsSet(MODE_KEY, next);
  return next;
}

/** true once: the first switch to the camera shows the "hold to record" line, never again. */
export function takeHint(): boolean {
  if (lsGet(HINT_KEY)) return false;
  lsSet(HINT_KEY, '1');
  return true;
}
