import { signal } from '@preact/signals';

/** What the composer tray shows for a message that is still being uploaded (the real bubble appears once the upload is complete). */
export interface SendView {
  id: string;
  chatId: string;
  kind: 'photo' | 'file' | 'voice';
  /** standard base64 JPEG (photos) */
  thumb?: string;
  bg?: string;
  /** number of attachments (album) */
  count: number;
  name?: string;
  progress: number;
  state: 'uploading' | 'waiting' | 'failed' | 'sending';
  cancel(): void;
  retry(): void;
}

export const sendViews = signal<SendView[]>([]);
