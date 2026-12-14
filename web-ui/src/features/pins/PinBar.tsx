import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { toast } from '../../app/toast';
import { IconUnpin } from '../../ui/Icons';
import { jumpToMessage, snippetOf } from '../messages/reply';
import { catchUp, pin, retry, subscribe, type PinItem, type PinList } from './sync';
import { setPinned } from './marks';
import { ps } from './strings';
import './pins.css';

const SEGS = 4; // segment indicators shown at most (the window follows the current pin)
const LEAVE_MS = 160; // the bar's fade-out (120 ms, --dur-xs) plus slack
const SWAP_MS = 160; // old text slides up / fades, new one slides in from below

/** Segment indicators (one per pin, the current one highlighted); more than SEGS pins: a sliding window of SEGS. */
function Segments({ n, idx }: { n: number; idx: number }) {
  const shown = Math.min(n, SEGS);
  const start = Math.max(0, Math.min(idx - 1, n - shown));
  const on = idx - start;
  return (
    <span class="pinbar-segs" aria-hidden="true" style={`--n:${shown};--on:${on}`}>
      <span class="pinbar-thumb" />
      {Array.from({ length: shown }, (_, i) => (
        <span key={i} class={`pinbar-seg${i === on ? ' on' : ''}`} />
      ))}
    </span>
  );
}

/**
 * The bar above the message list (ADR-013): the current pin as a one-line snippet, segment indicators, tap = jump to it and move on to the next
 * older one (wrapping), a small unpin button on the right. Enters / leaves with a short height + opacity animation (CSS, reduced-motion aware).
 * Loaded lazily by ChatView; renders nothing while the chat has no resolvable pin and no refused pin of mine.
 */
export function PinBar({ chatId }: { chatId: string }) {
  const [list, setList] = useState<PinList | null>(null);
  const [shown, setShown] = useState<PinList | null>(null); // last non-empty list: kept while the bar animates out
  const [open, setOpen] = useState(false);
  const [cur, setCur] = useState<string | null>(null);
  const seen = useRef(new Set<string>());

  useEffect(() => {
    setList(null);
    setShown(null);
    setOpen(false);
    setCur(null);
    seen.current = new Set();
    const off = subscribe(chatId, (l) => {
      const fresh = l.items.some((i) => !seen.current.has(i.id));
      const first = seen.current.size === 0;
      seen.current = new Set(l.items.map((i) => i.id));
      if (fresh && !first) setCur(null); // a new pin: the bar goes back to the newest one
      setPinned(chatId, l.ids);
      setList(l);
      if (l.items.length > 0 || l.failed) setShown(l);
    });
    void catchUp(chatId).catch(() => undefined); // safety net once per open
    return () => {
      off();
      setPinned(chatId, null);
    };
  }, [chatId]);

  const has = !!list && (list.items.length > 0 || list.failed);
  useEffect(() => {
    if (has) {
      const r = requestAnimationFrame(() => setOpen(true)); // one frame after mount: the transition has a start state
      return () => cancelAnimationFrame(r);
    }
    setOpen(false);
    const t = setTimeout(() => setShown(null), LEAVE_MS);
    return () => clearTimeout(t);
  }, [has]);

  const items = shown?.items ?? [];
  const n = items.length;
  const idx = Math.max(0, items.findIndex((i) => i.id === cur));
  const it: PinItem | undefined = items[idx];
  const failed = !!shown?.failed;
  const title = n > 1 ? ps('titleN', { n: idx + 1 }) : ps('title');
  const snip = it ? snippetOf(it.view) : '';
  // pin switch: remember what was shown and draw it sliding out above the new text
  const key = failed ? 'failed' : (it?.id ?? '');
  const prev = useRef<{ key: string; title: string; snip: string; failed: boolean } | null>(null);
  const [leaving, setLeaving] = useState<{ title: string; snip: string; failed: boolean } | null>(null);
  useLayoutEffect(() => {
    const p = prev.current;
    prev.current = shown ? { key, title, snip, failed } : null;
    if (!p || !shown || p.key === key || !p.key) return;
    setLeaving(p);
    const t = setTimeout(() => setLeaving(null), SWAP_MS + 60);
    return () => clearTimeout(t);
  }, [key, !!shown]);
  if (!shown) return null;

  const tap = () => {
    if (failed) return void retry(chatId);
    if (!it) return;
    void jumpToMessage(chatId, it.id).then((found) => !found && toast(ps('gone')));
    setCur(items[(idx + 1) % n]!.id);
  };
  const unpin = () => {
    if (!it) return;
    void pin(chatId, { clientMsgId: it.id, seq: it.seq, senderUserId: it.view.senderUserId, kind: it.view.kind }, false).then((r) => !r.ok && toast(ps('err')));
  };

  return (
    <div class={`pinbar-wrap${open ? ' open' : ''}`} data-testid="pin-bar">
      <div class="pinbar-clip">
        <div class="pinbar" role="group" aria-label={ps('list')}>
          <button type="button" class="pinbar-main" onClick={tap} aria-label={failed ? ps('failed') : `${title}: ${snip}`}>
            <Segments n={Math.max(n, 1)} idx={idx} />
            <span class="pinbar-texts">
              <span class="pinbar-text" key={key}>
                <span class="pinbar-title">{title}</span>
                {failed ? (
                  <span class="pinbar-snip failed">{ps('failed')}</span>
                ) : (
                  <span class="pinbar-snip">
                    <bdi>{snip}</bdi>
                  </span>
                )}
              </span>
              {leaving && (
                <span class="pinbar-text out" aria-hidden="true">
                  <span class="pinbar-title">{leaving.title}</span>
                  <span class={`pinbar-snip${leaving.failed ? ' failed' : ''}`}>
                    <bdi>{leaving.failed ? ps('failed') : leaving.snip}</bdi>
                  </span>
                </span>
              )}
            </span>
          </button>
          {it && !failed && (
            <button type="button" class="icon-btn pinbar-unpin" aria-label={ps('unpin')} onClick={unpin}>
              <IconUnpin />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
