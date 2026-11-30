import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { lockGeneration, onLock } from '../../app/lockCleanup';
import { chats } from '../../app/state';
import { listTime } from '../../app/format';
import { chatPath, navigate } from '../../app/router';
import { lang } from '../../i18n';
import type { Snippet } from '../../search/text';
import { Avatar } from '../../ui/Avatar';
import { PAGE_LIMIT, loadMore, runSearch } from './global';
import { type Jump, jump, output, phase, query, serviceIfLoaded } from './state';
import { ts } from './strings';

export const ROW_H = 68;
let jumpN = 0;

function Marked({ s }: { s: Snippet }) {
  return (
    <>
      {s.leading && '… '}
      {s.segs.map((g, i) => (g.hit ? <mark key={i} class="sr-mark">{g.text}</mark> : g.text))}
      {s.trailing && ' …'}
    </>
  );
}

const snipCache = new Map<string, Snippet | null>();
onLock(() => snipCache.clear()); // snippets are message text
/** For tests: how many snippets are cached. */
export const snippetCacheSize = (): number => snipCache.size;

/** Fetches a snippet and caches it, unless the app was locked while it was being read (then the text must not come back into the cache). */
export function loadSnippet(k: string, ref: { chatId: string; seq: number }, q: NonNullable<typeof output.value>['query'], fuzzy: boolean): Promise<Snippet | null> | undefined {
  const gen = lockGeneration();
  return serviceIfLoaded()
    ?.snippetOf(ref, q, fuzzy)
    .then((s) => {
      if (gen !== lockGeneration()) return null;
      if (snipCache.size > 600) snipCache.clear();
      snipCache.set(k, s);
      return s;
    });
}

function Row({ chatId, seq, ts: time, text, fuzzy, q }: { chatId: string; seq: number; ts: number; text: string; fuzzy: boolean; q: NonNullable<typeof output.value>['query'] }) {
  const [sn, setSn] = useState<Snippet | null | undefined>(() => snipCache.get(`${chatId}:${seq}:${text}`));
  const chat = chats.value.find((c) => c.chatId === chatId);
  useEffect(() => {
    const k = `${chatId}:${seq}:${text}`;
    if (snipCache.has(k)) {
      setSn(snipCache.get(k));
      return;
    }
    let live = true;
    void loadSnippet(k, { chatId, seq }, q, fuzzy)
      ?.then((s) => live && setSn(s))
      .catch(() => live && setSn(null));
    return () => {
      live = false;
    };
  }, [chatId, seq, text]);
  const title = chat?.title ?? '';
  const open = (e: Event): void => {
    e.preventDefault();
    const j: Jump = { chatId, seq, query: text, n: ++jumpN };
    jump.value = j;
    navigate(chatPath(chatId));
  };
  return (
    <a class="sr-row" href={chatPath(chatId)} onClick={open} data-seq={seq} data-chat={chatId}>
      <Avatar id={chatId} name={title} />
      <span class="sr-main">
        <span class="sr-top">
          <span class="sr-title"><bdi>{title}</bdi></span>
          <time class="sr-time">{listTime(time)}</time>
        </span>
        <span class="sr-snip">{sn ? <bdi><Marked s={sn} /></bdi> : ' '}</span>
      </span>
    </a>
  );
}

/** Fixed-height windowed list: the chat-list column (`.list-override`) is the scroller. */
function List({ out }: { out: NonNullable<typeof output.value> }) {
  const root = useRef<HTMLUListElement>(null);
  const [win, setWin] = useState({ a: 0, b: 14 });
  const n = out.rows.length;
  useLayoutEffect(() => {
    const el = root.current;
    const sc = el?.closest<HTMLElement>('.list-override');
    if (!el || !sc) return;
    const calc = (): void => {
      const top = sc.scrollTop - el.offsetTop;
      const a = Math.max(0, Math.floor(top / ROW_H) - 4);
      const b = Math.min(n, Math.ceil((top + sc.clientHeight) / ROW_H) + 4);
      setWin((w) => (w.a === a && w.b === b ? w : { a, b }));
      if (b >= n - 6 && out.total > n && n < PAGE_LIMIT) loadMore();
    };
    let raf = 0;
    const onScroll = (): void => {
      if (!raf) raf = requestAnimationFrame(() => ((raf = 0), calc()));
    };
    sc.addEventListener('scroll', onScroll, { passive: true });
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(onScroll) : null;
    ro?.observe(sc);
    sc.scrollTop = 0;
    calc();
    return () => {
      sc.removeEventListener('scroll', onScroll);
      ro?.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [out.text, n]);
  return (
    <ul class="sr-list" ref={root} style={{ blockSize: `${n * ROW_H}px` }} aria-label={ts('results')}>
      {out.rows.slice(win.a, win.b).map((r, i) => (
        <li key={`${r.chatId}:${r.seq}`} style={{ transform: `translateY(${(win.a + i) * ROW_H}px)` }}>
          <Row chatId={r.chatId} seq={r.seq} ts={r.ts} text={out.text} fuzzy={out.fuzzy} q={out.query} />
        </li>
      ))}
    </ul>
  );
}

/** Global results (replaces the chat rows while a query is active). */
export function Results() {
  void lang.value;
  const out = output.value;
  const ph = phase.value;
  const svc = serviceIfLoaded();
  const prog = svc?.progress.value.value ?? null;
  const q = query.value.trim();

  // while the history backfill runs, refine the answer as new documents become searchable (at most every 2 s; new documents arrive from live messages and the backfill)
  useEffect(() => {
    const s = serviceIfLoaded();
    if (!s) return;
    let last = 0;
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = s.indexed.subscribe(() => {
      clearTimeout(t);
      const wait = Math.max(0, 2000 - (Date.now() - last));
      t = setTimeout(() => {
        last = Date.now();
        if (query.peek().trim()) void runSearch(query.peek(), true);
      }, wait);
    });
    return () => {
      off();
      clearTimeout(t);
    };
  }, [svc]);

  return (
    <div class="sr-root">
      {prog !== null && (
        <div class="sr-note" role="status">
          {ts('indexing', { pct: Math.floor(prog * 100) })}
        </div>
      )}
      {svc?.notice.value === 'quota' && (
        <div class="sr-note" role="status">
          {ts('quota')}
        </div>
      )}
      {ph === 'error' ? (
        <p class="sr-calm" role="status">{ts('unavailable')}</p>
      ) : out && out.rows.length > 0 ? (
        <>
          <List out={out} />
          <div class="sr-sr" role="status" aria-live="polite">{`${out.total}`}</div>
        </>
      ) : out && ph === 'done' ? (
        <p class="sr-calm" role="status">{q ? ts('noneFor', { q }) : ts('none')}</p>
      ) : null}
    </div>
  );
}
