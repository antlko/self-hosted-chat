/**
 * Forwarding attachments (lazy chunk). Media blobs are bound to the chat they were uploaded to (the server checks membership), and each
 * upload gets its own key: so the attachment is downloaded and decrypted ONCE (the same verified path as viewing it), then re-encrypted with a
 * NEW random key and nonce prefix and uploaded to every target chat through the normal sender (resumable, quota and size limits enforced by the
 * server and the upload job). The original key never leaves the body it came in; nothing but ciphertext reaches the server.
 */
import { lockGeneration } from '../../app/lockCleanup';
import type { FileBody, FwdInfo, PhotoBody, PhotoItem, VnoteBody, VoiceBody } from '../../engine/body';
import { mediaCache } from '../../media/cache';
import { fetchMediaBlob, limited } from '../media/net';
import { sender } from '../media/sender';

type Media = PhotoBody | FileBody | VoiceBody | VnoteBody;

/**
 * Starts one upload per target chat; resolves once the attachment was fetched and every upload is queued, with the targets whose upload could not be started
 * (the others ARE queued and must not be retried). Throws only before anything was queued (download failed, app locked). The messages appear in each chat
 * when its upload finishes.
 */
export async function forwardMedia(body: Media, targets: string[], fwd: FwdInfo): Promise<string[]> {
  const failed: string[] = [];
  const each = (f: (chatId: string) => unknown): string[] => {
    for (const chatId of targets) {
      try {
        f(chatId);
      } catch {
        failed.push(chatId);
      }
    }
    return failed;
  };
  const extras = { fwd };
  // The app can be locked while the (up to 64 MiB) attachment downloads: the decrypted bytes are then dropped, never handed to the uploader.
  const gen = lockGeneration();
  const locked = (): void => {
    if (gen !== lockGeneration()) throw new Error('locked');
  };
  // the message was deleted for everyone while the attachment downloaded: its media is purged and must not be re-sent
  const purged = (ids: string[]): void => {
    if (ids.some((id) => mediaCache.isPurged(id))) throw new Error('deleted');
  };
  if (body.t === 'photo') {
    const items: PhotoItem[] = [body, ...(body.more ?? [])];
    const atts: { blob: Blob; w: number; h: number; thumb: string; bg: string }[] = [];
    for (const it of items) {
      const blob = await limited(() => fetchMediaBlob(it)); // one at a time: bounded memory
      locked();
      purged([it.mediaId]);
      atts.push({ blob, w: it.w, h: it.h, thumb: it.thumb ?? '', bg: it.bg ?? '808080' });
    }
    return each((chatId) => sender().photos(chatId, atts, body.caption, extras));
  }
  const blob = await limited(() => fetchMediaBlob(body));
  locked();
  purged([body.mediaId]);
  if (body.t === 'file') {
    return each((chatId) => sender().file(chatId, blob, body.name, extras));
  } else if (body.t === 'vnote') {
    return each((chatId) => sender().vnote(chatId, { blob, mime: body.mime, duration: body.duration, side: body.side, thumb: body.thumb }, extras));
  } else {
    return each((chatId) => sender().voice(chatId, { blob, mime: body.mime, duration: body.duration, waveform: body.waveform }, extras));
  }
}
