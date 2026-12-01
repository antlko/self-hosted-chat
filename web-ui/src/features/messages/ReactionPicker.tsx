import { useEffect, useRef } from 'preact/hooks';
import { REACTIONS } from '../../engine';
import { closePicker, closePickerSoon, keepPicker, myEmoji, picker, react } from './reactions';
import { ms } from './strings';

/** Focus goes back to the heart the picker belongs to (when the row is still there). */
function focusHeart(cmid: string): void {
  for (const m of document.querySelectorAll<HTMLElement>('.msg[data-cmid]')) if (m.dataset.cmid === cmid) m.querySelector<HTMLElement>('.rx-heart')?.focus({ preventScroll: true });
}

const W = REACTIONS.length * 38 + 12;
const H = 44;

/** Desktop hover picker: a horizontal pill of the reaction emoji above the heart (below it when there is no room). Fixed to the viewport (the virtual list clips), flips and clamps. */
export function ReactionPicker() {
  const p = picker.value;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!p) return;
    if (p.focus) ref.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
    const out = (e: Event) => {
      if (!ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('.rx-heart')) closePicker();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation(); // closes the picker only, nothing else that listens for Escape
        closePicker();
        focusHeart(p.msg.clientMsgId);
      }
    };
    addEventListener('pointerdown', out, true);
    addEventListener('keydown', key, true);
    addEventListener('scroll', closePicker, true);
    return () => {
      removeEventListener('pointerdown', out, true);
      removeEventListener('keydown', key, true);
      removeEventListener('scroll', closePicker, true);
    };
  }, [p]);
  if (!p) return null;
  const mine = myEmoji(p.msg);
  const gap = 6;
  const below = p.rect.top - H - gap < 8;
  const y = below ? p.rect.bottom + gap : p.rect.top - H - gap;
  const cx = (p.rect.left + p.rect.right) / 2;
  const x = Math.max(8, Math.min(cx - W / 2, innerWidth - W - 8));
  return (
    <div
      ref={ref}
      class={`rx-picker${below ? ' below' : ''}`}
      role="group"
      aria-label={ms('rxList')}
      style={{ left: `${x}px`, top: `${y}px` }}
      onPointerEnter={keepPicker}
      onPointerLeave={closePickerSoon}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const bs = [...(ref.current?.querySelectorAll<HTMLElement>('button') ?? [])];
        const i = bs.indexOf(document.activeElement as HTMLElement);
        bs[(i + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length]?.focus();
      }}
    >
      {REACTIONS.map((e) => (
        <button
          key={e}
          type="button"
          class={`rx-pick${e === mine ? ' mine' : ''}`}
          aria-pressed={e === mine}
          aria-label={ms('rxWith', { e })}
          onClick={() => {
            react(p.msg, e);
            closePicker();
            focusHeart(p.msg.clientMsgId);
          }}
        >
          {e}
        </button>
      ))}
    </div>
  );
}
