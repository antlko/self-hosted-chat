import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { MessageView, PinBody } from '../../engine';
import { jumpToMessage } from '../messages/reply';
import { toast } from '../../app/toast';
import { senderLabel, target } from './sync';
import { ps } from './strings';
import './pins.css';

/** Pieces of a "{name} ..." template around the name (the name itself goes in a <bdi>). */
const split = (tpl: string): [string, string] => {
  const i = tpl.indexOf('{name}');
  return [tpl.slice(0, i), tpl.slice(i + 6)];
};

/**
 * The service line of a stored `pin` row (ADR-013): centred like a day separator, not a bubble. Tappable when the target resolves here
 * (jumps to it). An unpin row draws nothing (grouping.ts does not even list it).
 */
export function PinNote({ msg }: { msg: MessageView }) {
  const b = msg.body as PinBody | null;
  const ok = !!b && b.t === 'pin' && b.on;
  const [tgt, setTgt] = useState<{ seq: number } | null>(null);
  useEffect(() => {
    if (!ok) return;
    let live = true;
    void target(msg.chatId, b).then((r) => live && setTgt(r), () => undefined);
    return () => {
      live = false;
    };
  }, [msg.chatId, ok, b?.id, b?.from]);
  if (!ok || !b) return null;
  const who = senderLabel(msg.chatId, msg.senderUserId);
  let text: ComponentChildren;
  if (who === null) text = ps('noteMe');
  else {
    const [pre, post] = split(ps('noteBy'));
    text = (
      <>
        {pre}
        <bdi>{who || ps('noteUnknown')}</bdi>
        {post}
      </>
    );
  }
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
