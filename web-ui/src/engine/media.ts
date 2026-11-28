/**
 * Media sending hook (S5). Media bodies go through the same queue as text
 * (`Engine.enqueueBody`): sealed once, outbox row + advanced chain state persisted in ONE write before anything is sent,
 * sealed at rest like every body (ADR-001). Nothing here weakens the engine contracts; it only passes a different body.
 */
import { EngineError } from './errors';
import type { Engine } from './engine';
import { decodeBody, encodeBody, MAX_ALBUM, MAX_BODY_BYTES, type FileBody, type PhotoBody, type VoiceBody } from './body';

export type MediaBody = PhotoBody | FileBody | VoiceBody;

/** Queues a photo / file / voice message. Resolves with its clientMsgId once persisted in the outbox. */
export function sendMedia(engine: Engine, chatId: string, body: MediaBody): Promise<string> {
  const bytes = encodeBody(body);
  if (bytes.length > MAX_BODY_BYTES) return Promise.reject(new EngineError('MESSAGE_TOO_LARGE'));
  // the same strict validation the receiver applies: never queue what the peer would refuse to read
  const back = decodeBody(bytes);
  if (!back || back.t !== body.t) return Promise.reject(new EngineError('BAD_ARGUMENT', 'invalid media body'));
  if (body.t === 'photo' && (body.more?.length ?? 0) > MAX_ALBUM - 1) return Promise.reject(new EngineError('BAD_ARGUMENT', 'album too large'));
  return engine.enqueueBody(chatId, body);
}
