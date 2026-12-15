import { signal } from '@preact/signals';
import { onLock } from '../app/lockCleanup';
import type { MediaErrorCode } from './errors';

/** What the composer tray shows for a message that is still being uploaded (the real bubble appears once the upload is complete). */
export interface SendView {
  id: string;
  chatId: string;
  kind: 'photo' | 'file' | 'voice' | 'vnote';
  /** standard base64 JPEG (photos) */
  thumb?: string;
  bg?: string;
  /** number of attachments (album) */
  count: number;
  name?: string;
  progress: number;
  state: 'uploading' | 'waiting' | 'failed' | 'sending';
  /** why it stopped (failed / waiting), when the server said */
  error?: MediaErrorCode;
  /** a big file: kept on the server for a limited time only */
  big?: boolean;
  cancel(): void;
  retry(): void;
}

export const sendViews = signal<SendView[]>([]);

// App lock: the engine is stopped, a finished upload could not be queued any more. Cancel what is in flight (drops the plaintext blobs) and hide the tray.
onLock(() => {
  for (const v of [...sendViews.peek()]) v.cancel();
  sendViews.value = [];
});
