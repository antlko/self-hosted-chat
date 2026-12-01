/**
 * Reactions, the small always-loaded part: the toggle rule, the state of the hover picker, and the signature that `sameMessage` compares.
 * The chips are `Chips.tsx` (static), the picker is `ReactionPicker.tsx` (loaded on first hover). One reaction per person per message (docs/PROTOCOL.md 5d).
 */
import { signal } from '@preact/signals';
import { onLock } from '../../app/lockCleanup';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import type { MessageView } from '../../engine';
import { ms } from './strings';

/** My current reaction on the message (a queued one counts). */
export const myEmoji = (m: MessageView): string | undefined => m.myReaction?.emoji ?? m.reactions?.find((r) => r.mine)?.emoji;

/** Set `emoji`; the one that is already mine removes it. Failures (rejected call, refused outcome) toast once. */
export function react(msg: MessageView, emoji: string): void {
  const next = myEmoji(msg) === emoji ? null : emoji;
  engine
    .setReaction(msg.chatId, msg.clientMsgId, next)
    .then((o) => {
      if (o === 'not-found' || o === 'not-reactable' || o === 'not-sent') toast(ms('rxFail'));
    })
    .catch(() => toast(ms('rxFail')));
}

/** Everything about the reactions of a message that the bubble shows: when this string is equal, the bubble need not re-render. */
export const reactionSig = (m: MessageView): string => {
  if (!m.reactions?.length && !m.myReaction) return '';
  const my = m.myReaction;
  return (m.reactions ?? []).map((r) => `${r.emoji}:${r.userIds.join(',')}${r.mine ? '*' : ''}`).join('|') + (my ? `#${my.emoji}${my.pending ? '~' : ''}` : '');
};

export interface PickerState {
  msg: MessageView;
  /** Viewport rectangle of the heart; `left`: the picker opens to the left of it (outgoing messages). */
  rect: { left: number; right: number; top: number; bottom: number };
  left: boolean;
  /** Opened from the keyboard: focus moves into the picker. */
  focus: boolean;
}
export const picker = signal<PickerState | null>(null);
onLock(() => (picker.value = null));
let timer: ReturnType<typeof setTimeout> | undefined;
export function openPicker(msg: MessageView, heart: HTMLElement, focus = false): void {
  clearTimeout(timer);
  const r = heart.getBoundingClientRect();
  const b = heart.closest('.bubble')?.getBoundingClientRect();
  picker.value = { msg, rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom }, left: !!b && r.left < b.left, focus };
}
export function closePicker(): void {
  clearTimeout(timer);
  if (picker.peek()) picker.value = null;
}
/** Leaving the heart or the picker closes it after a short grace period, so the pointer can travel between the two. */
export function closePickerSoon(): void {
  clearTimeout(timer);
  timer = setTimeout(closePicker, 220);
}
export const keepPicker = (): void => clearTimeout(timer);
