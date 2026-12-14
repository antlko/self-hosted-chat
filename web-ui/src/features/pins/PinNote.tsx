import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { MessageView, PinBody } from '../../engine';
import { jumpToMessage } from '../messages/reply';
import { toast } from '../../app/toast';
import { noteTarget } from './note';
import { senderLabel, target } from './sync';
import { pinsVersion } from './store';
import { ps, type PinKey } from './strings';
import './pins.css';

/**
 * The service line of a stored `pin` row (ADR-013): centred like a day separator, not a bubble. Tappable when the target resolves here
 * (jumps to it). An unpin row draws nothing (grouping.ts does not even list it).
 */
export function PinNote({ msg }: { msg: MessageView }) {
  const b = msg.body as PinBody | null;
  const ok = !!b && b.t === 'pin' && b.on;
  const [tgt, setTgt] = useState<{ seq: number; view: MessageView } | null>(null);
  const ver = pinsVersion.value; // the target arrived / was deleted: look again
  useEffect(() => {
    if (!ok) return;
    let live = true;
    void target(msg.chatId, b).then((r) => live && setTgt(r), () => undefined);
    return () => {
      live = false;
    };
  }, [msg.chatId, ok, b?.id, b?.from, ver]);
  if (!ok || !b) return null;
  const who = senderLabel(msg.chatId, msg.senderUserId);
  const nt = noteTarget(tgt?.view);
  const who2 = who === null ? 'Me' : 'By';
  const kind = nt.k === 'none' ? '' : nt.k === 'text' ? 'Text' : nt.k === 'photo' ? 'Photo' : nt.k === 'file' ? 'File' : 'Voice';
  const tpl = ps(`note${who2}${kind}` as PinKey);
  const text: ComponentChildren = tpl.split(/(\{name\}|\{text\})/).map((p, i) =>
    p === '{name}' ? <bdi key={i}>{who || ps('noteUnknown')}</bdi> : p === '{text}' ? <bdi key={i}>{nt.k === 'text' ? nt.text : ''}</bdi> : p,
  );
  const go = () => void jumpToMessage(msg.chatId, b.id).then((found) => !found && toast(ps('gone')));
  return (
    <div class="pinline-line" data-testid="pin-line">
      {tgt ? (
        <button type="button" class="pinline-pill go" onClick={go}>
          {text}
        </button>
      ) : (
        <span class="pinline-pill">{text}</span>
      )}
    </div>
  );
}
