import { engine } from '../../app/state';
import { sendMedia } from '../../engine/media';
import { mediaCache } from '../../media/cache';
import { Sender } from '../../media/send';
import { UploadJob, browserUploadDeps } from '../../media/upload';

let s: Sender | undefined;
/** The page-wide sender (lazy chunk): uploads, then queues the message through the engine. */
export function sender(): Sender {
  s ??= new Sender({
    makeJob: (p) => new UploadJob(p, browserUploadDeps()),
    enqueue: (chatId, body) => sendMedia(engine, chatId, body),
    cache: mediaCache,
    uuid: () => crypto.randomUUID(),
  });
  return s;
}
