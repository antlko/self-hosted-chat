/**
 * Forwarding attachments (lazy chunk). FORWARD BY REFERENCE: for every target chat the client asks the server to also serve the existing blob to that
 * chat (POST /api/media/{id}/ref, allowed only for a member of both chats) and queues a message whose body carries the SAME mediaId / key / nonce prefix.
 * Nothing is downloaded, decrypted, re-encrypted or uploaded; the key still only travels inside end-to-end encrypted bodies. The server learns that blob X
 * is linked to chats A and B (docs/SECURITY.md). When the server says the blob is gone (404 / 410: purged, expired big file) the target falls back to the
 * old path: download and decrypt ONCE (the same verified path as viewing it), re-encrypt with a NEW random key and nonce prefix and upload through the
 * normal sender (resumable, quota and size limits enforced by the server and the upload job).
 */
import { lockGeneration } from '../../app/lockCleanup';
import type { FileBody, FwdInfo, PhotoBody, PhotoItem, VnoteBody, VoiceBody } from '../../engine/body';
import { mediaCache } from '../../media/cache';
import { addMediaRef, fetchMediaBlob, limited } from '../media/net';
import { sender } from '../media/sender';

type Media = PhotoBody | FileBody | VoiceBody | VnoteBody;

/** The fallback: one upload per target chat (see the file comment). Throws before anything was queued (download failed, app locked, message deleted). */
async function reupload(body: Media, targets: string[], fwd: FwdInfo): Promise<string[]> {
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

/**
 * Forwards one attachment message into every target. Resolves with the targets where it could not be started (the others ARE queued or uploading and must
 * not be retried). Throws only before anything was queued (the message was deleted for everyone meanwhile, app locked).
 */
export async function forwardMedia(body: Media, targets: string[], fwd: FwdInfo): Promise<string[]> {
  const ids = [body.mediaId, ...(body.t === 'photo' ? (body.more ?? []).map((m) => m.mediaId) : [])];
  const gen = lockGeneration();
  const guard = (): void => {
    if (gen !== lockGeneration()) throw new Error('locked');
    if (ids.some((id) => mediaCache.isPurged(id))) throw new Error('deleted');
  };
  guard();
  const failed: string[] = [];
  const fallback: string[] = [];
  const copy = { ...body, fwd } as Media;
  delete copy.reply; // the forwarded copy never quotes the original's reply
  for (const chatId of targets) {
    try {
      let all = true;
      for (const id of ids) {
        if (!(await addMediaRef(id, chatId))) {
          all = false;
          break;
        }
      }
      guard();
      if (all) await sender().reference(chatId, copy);
      else fallback.push(chatId);
    } catch {
      failed.push(chatId); // offline, rate limited, locked or refused meanwhile: not queued, retryable
    }
  }
  if (fallback.length) {
    try {
      failed.push(...(await reupload(body, fallback, fwd)));
    } catch {
      failed.push(...fallback);
    }
  }
  return failed;
}

