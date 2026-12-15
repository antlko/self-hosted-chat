import './cards.css';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { MessageView, PollBody } from '../../../engine';
import { Avatar } from '../../../ui/Avatar';
import { IconMore } from '../../../ui/Icons';
import { cs } from './strings';
import { person, report, useCards } from './use';

type Res = { ok: true } | { ok: false; error: string };

const GAP = 8;

/**
 * Where the 3-dots popover goes. It opens upward by default; when the room above the button (down to `top`, the visible top of the scroll
 * container) is smaller than the menu and the room below is larger, it opens downward. `dx` nudges it sideways to stay inside the viewport.
 * `m` is the menu's rect as laid out upward with no nudge.
 */
export function placeMenu(btn: { top: number; bottom: number }, m: { left: number; right: number; width: number; height: number }, view: { top: number; bottom: number; width: number }) {
  const above = btn.top - Math.max(view.top, 0) - 4;
  const below = Math.min(view.bottom, innerHeight) - btn.bottom - 4;
  const down = above < m.height + GAP && below > above;
  const dx = m.left < GAP ? GAP - m.left : m.right > view.width - GAP ? view.width - GAP - m.right : 0;
  return { down, dx: Math.round(dx) };
}

/** the nearest ancestor that scrolls vertically (the message list), or null */
function scroller(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === 'auto' || o === 'scroll') return p;
  }
  return null;
}

/**
 * The poll bubble. Before you vote (and while it is open) the options are plain choices; after you vote, after the close, and always for the author
 * the options show bars, percentages and the voters (ADR-015: voters are visible, no fake anonymity). Single choice: a tap votes. Multiple: tick
 * options, then "Vote". Once you have voted the choice controls are gone (results only) and a 3-dots menu offers "Revote" (the controls come back,
 * the next vote replaces the old one), "Take back vote" and, for the author, "Close poll".
 */
export function PollCard({ msg }: { msg: MessageView }) {
  const cards = useCards(msg.chatId);
  const body = msg.body as PollBody | null;
  const v = cards?.poll(msg) ?? null;
  const [sel, setSel] = useState<number[]>([]);
  const [confirm, setConfirm] = useState(false);
  const [revoting, setRevoting] = useState(false);
  const [menu, setMenu] = useState(false);
  const [place, setPlace] = useState({ down: false, dx: 0 });
  const more = useRef<HTMLDivElement>(null);
  const dots = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const closeMenu = (back: boolean) => {
    setMenu(false);
    if (back) dots.current?.focus({ preventScroll: true });
  };
  const mine = v?.mine.join(',') ?? '';
  useEffect(() => setSel(v?.mine ?? []), [mine]);
  useEffect(() => {
    if (!menu) return;
    const away = (e: Event) => !more.current?.contains(e.target as Node) && closeMenu(false);
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [menu]);
  useLayoutEffect(() => {
    const el = list.current;
    const btn = dots.current;
    if (!menu || !el || !btn) return setPlace({ down: false, dx: 0 });
    const r = el.getBoundingClientRect();
    const b = btn.getBoundingClientRect();
    const sc = scroller(more.current)?.getBoundingClientRect();
    setPlace(placeMenu(b, { left: r.left - place.dx, right: r.right - place.dx, width: r.width, height: r.height }, { top: sc?.top ?? 0, bottom: sc?.bottom ?? innerHeight, width: innerWidth }));
    el.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [menu]);
  if (!body || body.t !== 'poll') return <span class="muted-text">{cs('poll')}</span>;
  const sent = msg.seq !== null;
  const run = async (fn: (s: typeof import('../sync')) => Promise<Res>): Promise<boolean> => report(await fn(await import('../sync')));

  const voted = (v?.mine.length ?? 0) > 0;
  const results = !!v?.showResults;
  /** the choice controls (radio / checkbox) are shown: not voted yet, or "Revote" was chosen; never after the close */
  const picking = !!v && v.canVote && (!voted || revoting);
  const submit = async (ch: number[]) => {
    if (await run((s) => s.vote(msg.chatId, msg, ch))) setRevoting(false);
  };
  const choose = (i: number) => {
    if (!picking || !sent) return;
    if (!body.multi) return void submit([i]);
    setSel(sel.includes(i) ? sel.filter((x) => x !== i) : [...sel, i]);
  };
  const items = [
    ...(voted && !v?.closed ? [{ id: 'revote', label: cs('pollRevote'), go: () => (setSel(v?.mine ?? []), setRevoting(true)) }] : []),
    ...(voted && !v?.closed ? [{ id: 'take', label: cs('pollTake'), go: () => void submit([]) }] : []),
    ...(v?.canEnd && sent ? [{ id: 'close', label: cs('pollClose'), go: () => setConfirm(true), danger: true }] : []),
  ];
  const onKey = (e: KeyboardEvent) => {
    if (!menu) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
    } else if (e.key === 'Tab') closeMenu(true); // focus goes back to the button first, then Tab moves on from it
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const rows = [...(list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
      const n = rows.length;
      const i = rows.indexOf(document.activeElement as HTMLElement);
      rows[e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n]?.focus({ preventScroll: true });
    }
  };
  const total = v?.voters ?? 0;
  const opts = v?.opts ?? body.opts.map((text) => ({ text, count: 0, voters: [] as string[], pct: 0, mine: false }));
  return (
    <div class={`pc${v?.pending ? ' pending' : ''}${v?.closed ? ' closed' : ''}`} data-testid="poll-card">
      <div class="pc-q">
        <bdi>{body.q}</bdi>
      </div>
      <div class={`pc-hint${v?.closed ? ' closed' : ''}`}>{v?.closed ? cs('pollClosed') : body.multi ? cs('pollMultiHint') : cs('pollSingleHint')}</div>
      <ul class="pc-opts" role={body.multi ? 'group' : 'radiogroup'} aria-label={body.q}>
        {opts.map((o, i) => {
          const on = v ? (picking ? (body.multi ? sel.includes(i) : voted && o.mine) : o.mine) : false;
          const inner = (
            <>
              <i class="pc-fill" style={{ transform: `scaleX(${results ? o.pct / 100 : 0})` }} />
              {picking && <span class={`pc-mark${body.multi ? ' sq' : ''}${on ? ' on' : ''}`} aria-hidden="true" />}
              <span class="pc-text">
                <bdi>{o.text}</bdi>
              </span>
              <span class="pc-pct" aria-hidden={!results}>
                {results && o.count > 0 && (
                  <span class="pc-ppl" aria-label={cs('pollVoters', { names: o.voters.map((u) => person(msg.chatId, u).name).join(', ') })}>
                    {o.voters.slice(0, 3).map((u) => {
                      const p = person(msg.chatId, u);
                      return (
                        <span key={u} title={p.name}>
                          <Avatar id={u} name={p.name} size={16} {...(p.src ? { src: p.src } : {})} />
                        </span>
                      );
                    })}
                  </span>
                )}
                <span>{results ? `${o.pct}%` : ''}</span>
              </span>
            </>
          );
          const cls = `pc-opt${on ? ' on' : ''}${results ? ' res' : ''}${picking ? '' : ' static'}`;
          return (
            <li key={i}>
              {picking ? (
                <button type="button" class={cls} role={body.multi ? 'checkbox' : 'radio'} aria-checked={on} aria-disabled={!sent} onClick={() => choose(i)}>
                  {inner}
                </button>
              ) : (
                <div class={cls} data-mine={o.mine ? '1' : undefined}>
                  {inner}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div class="pc-foot">
        <span class="pc-n" aria-live="polite">
          {total === 0 ? cs('pollVotes0') : total === 1 ? cs('pollVotes1') : cs('pollVotes', { n: total })}
        </span>
        {body.multi && picking && (
          <button type="button" class="btn primary small" disabled={!sel.length || !sent} onClick={() => void submit(sel)}>
            {cs('pollVote')}
          </button>
        )}
        {revoting && (
          <button type="button" class="pc-link" onClick={() => setRevoting(false)}>
            {cs('pollCancel')}
          </button>
        )}
        {items.length > 0 && !confirm && (
          <div class="pc-more" ref={more} onKeyDown={onKey}>
            <button type="button" class="pc-dots" ref={dots} aria-label={cs('pollMore')} aria-haspopup="menu" aria-expanded={menu} onClick={() => (menu ? closeMenu(false) : setMenu(true))}>
              <IconMore />
            </button>
            {menu && (
              <div class={`pc-menu${place.down ? ' down' : ''}`} role="menu" ref={list} style={place.dx ? { translate: `${place.dx}px 0` } : undefined}>
                {items.map((it) => (
                  <button key={it.id} type="button" role="menuitem" class={`pc-mi${'danger' in it ? ' danger' : ''}`} onClick={() => (closeMenu(true), it.go())}>
                    {it.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {confirm && (
        <div class="pc-ask" role="alertdialog" aria-label={cs('pollClose')}>
          <span>{cs('pollCloseAsk')}</span>
          <div>
            <button type="button" class="btn danger small" onClick={() => void run((s) => s.endPoll(msg.chatId, msg)).then(() => setConfirm(false))}>
              {cs('pollClose')}
            </button>
            <button type="button" class="btn secondary small" onClick={() => setConfirm(false)}>
              {cs('keep')}
            </button>
          </div>
        </div>
      )}
      {v?.failed && (
        <button type="button" class="tc-retry" onClick={() => void import('../sync').then((s) => s.retry(msg.chatId))}>
          {cs('notSent')}
        </button>
      )}
    </div>
  );
}
