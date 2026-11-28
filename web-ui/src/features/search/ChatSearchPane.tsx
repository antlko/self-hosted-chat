import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { engine } from '../../app/state';
import { dayLabel, timeOf } from '../../app/format';
import type { ChatSummary, MessageView } from '../../engine';
import { lang } from '../../i18n';
import { type ParsedQuery, parseQuery } from '../../search/query';
import { type Seg, highlight } from '../../search/text';
import { VirtualList, type VListApi } from '../../ui/VirtualList';
import { Bubble } from '../messages/Bubble';
import { type Item, buildItems } from '../messages/grouping';
import { Ticks } from '../messages/Ticks';
import { IconDown, IconUp, IconX } from './icons';
import { type Jump, serviceIfLoaded } from './state';
import { ts } from './strings';

const SPAN = 30;
const PAGE = 40;

/** Chat bubble with highlighted matches (same markup/classes as Bubble, text kinds only). */
function HlBubble({ msg, first, last, sender, q, fuzzy, target }: { msg: MessageView; first: boolean; last: boolean; sender: string | null; q: ParsedQuery; fuzzy: boolean; target: boolean }) {
  const text = (msg.body as { text?: string } | null)?.text ?? '';
  const segs: Seg[] = useMemo(() => (q.empty ? [{ text, hit: false }] : highlight(text, q, fuzzy)), [text, q, fuzzy]);
  const failed = msg.outgoing && (msg.status === 'failed' || !!msg.failure);
  const status = failed ? 'failed' : msg.outgoing ? (msg.status ?? 'sent') : null;
  const cls = `msg ${msg.outgoing ? 'out' : 'in'}${first ? ' first' : ''}${last ? ' last' : ''}${target ? ' cs-target' : ''}`;
  return (
    <div class={cls} data-seq={msg.seq ?? ''} data-state={msg.state}>
      <div class="bubble">
        {sender && <div class="sender"><bdi>{sender}</bdi></div>}
        <span class="text">
          {segs.map((g, i) => (g.hit ? <mark key={i} class="sr-mark">{g.text}</mark> : g.text))}
        </span>
        <span class="meta">
          <time dateTime={new Date(msg.ts).toISOString()}>{timeOf(msg.ts)}</time>
          {status && <Ticks status={status} />}
        </span>
      </div>
    </div>
  );
}

interface Win {
  msgs: MessageView[];
  hasOlder: boolean;
  hasNewer: boolean;
  /** Remount key of the list (a new window = a new list at the target). */
  n: number;
  target: number | null;
}

export function ChatSearchPane({ chat, seed, onClose }: { chat: ChatSummary; seed: Jump | null; onClose: () => void }) {
  void lang.value;
  const chatId = chat.chatId;
  const svc = serviceIfLoaded();
  const input = useRef<HTMLInputElement>(null);
  const api = useRef<VListApi | null>(null);
  const [text, setText] = useState(seed?.query ?? '');
  const [matches, setMatches] = useState<number[]>([]);
  const [idx, setIdx] = useState(-1);
  const [fuzzy, setFuzzy] = useState(false);
  const [q, setQ] = useState<ParsedQuery>(() => parseQuery(seed?.query ?? ''));
  const [win, setWin] = useState<Win | null>(null);
  const [flash, setFlash] = useState(0);
  const [failed, setFailed] = useState(false);
  const run = useRef(0);
  const first = useRef(true);
  const winRef = useRef<Win | null>(null);
  winRef.current = win;
  const loading = useRef(false);
  const names = useMemo(() => new Map(chat.members.map((m) => [m.userId, m.name ?? ''] as const)), [chat.members]);

  const loadWindow = async (seq: number | null): Promise<void> => {
    try {
      const latest = await engine.loadLatest(chatId, 1);
      const newest = [...latest.messages].reverse().find((m) => m.seq !== null)?.seq ?? 0;
      const page = seq === null ? await engine.loadLatest(chatId, 50) : await engine.loadBefore(chatId, seq + SPAN + 1, SPAN * 2 + 1);
      const msgs = page.messages.filter((m) => m.seq !== null);
      const last = msgs[msgs.length - 1]?.seq ?? 0;
      setWin((w) => ({ msgs, hasOlder: page.hasMore, hasNewer: seq !== null && last < newest, n: (w?.n ?? 0) + 1, target: seq }));
      if (seq !== null) setFlash((f) => f + 1);
    } catch {
      setFailed(true);
    }
  };

  // run the query (debounced) -> matches; jump to the newest one (or to the seeded one)
  useEffect(() => {
    const id = ++run.current;
    const t = setTimeout(
      async () => {
        const trimmed = text.trim();
        if (!trimmed || !svc) {
          setMatches([]);
          setIdx(-1);
          setQ(parseQuery(''));
          if (!winRef.current || winRef.current.target !== null) void loadWindow(null);
          return;
        }
        try {
          const r = await svc.inChat(chatId, trimmed);
          if (id !== run.current) return;
          setQ(r.query);
          setFuzzy(r.fuzzy);
          setMatches(r.seqs);
          let i = r.seqs.length - 1;
          if (seed && trimmed === seed.query.trim()) {
            const at = r.seqs.indexOf(seed.seq);
            if (at >= 0 && first.current) i = at;
          }
          first.current = false;
          setIdx(i);
          if (i < 0) {
            if (!winRef.current) void loadWindow(null);
          } else await loadWindow(r.seqs[i]!);
        } catch {
          if (id === run.current) setFailed(true);
        }
      },
      first.current ? 0 : 120,
    );
    return () => clearTimeout(t);
  }, [text]);
  useEffect(() => {
    input.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const go = (to: number): void => {
    if (to < 0 || to >= matches.length) return;
    setIdx(to);
    const seq = matches[to]!;
    const w = winRef.current;
    const inWin = w?.msgs.some((m) => m.seq === seq);
    if (inWin && w) {
      const m = w.msgs.find((x) => x.seq === seq)!;
      const it = buildItems(w.msgs).find((i) => i.t === 'msg' && i.msg.key === m.key);
      if (it) api.current?.scrollToKey(it.key, 96);
      setWin({ ...w, target: seq });
      setFlash((f) => f + 1);
    } else void loadWindow(seq);
  };

  const items = useMemo(() => (win ? buildItems(win.msgs) : []), [win]);
  const targetKey = useMemo(() => {
    if (!win || win.target === null) return null;
    return items.find((i) => i.t === 'msg' && i.msg.seq === win.target)?.key ?? null;
  }, [items, win]);

  const onViewport = (v: { first: number; last: number }): void => {
    const w = winRef.current;
    if (!w || loading.current) return;
    if (v.first <= 4 && w.hasOlder) {
      const firstSeq = w.msgs[0]?.seq;
      if (firstSeq == null) return;
      loading.current = true;
      void engine
        .loadBefore(chatId, firstSeq, PAGE)
        .then((p) => {
          const have = new Set(w.msgs.map((m) => m.key));
          setWin((cur) => (cur && cur.n === w.n ? { ...cur, msgs: [...p.messages.filter((m) => m.seq !== null && !have.has(m.key)), ...cur.msgs], hasOlder: p.hasMore } : cur));
        })
        .finally(() => (loading.current = false));
    } else if (v.last >= items.length - 4 && w.hasNewer) {
      const lastSeq = w.msgs[w.msgs.length - 1]?.seq;
      if (lastSeq == null) return;
      loading.current = true;
      void engine
        .loadBefore(chatId, lastSeq + PAGE + 1, PAGE)
        .then(async (p) => {
          const more = p.messages.filter((m) => m.seq !== null && m.seq > lastSeq);
          const latest = await engine.loadLatest(chatId, 1);
          const newest = [...latest.messages].reverse().find((m) => m.seq !== null)?.seq ?? 0;
          const top = more[more.length - 1]?.seq ?? lastSeq;
          setWin((cur) => (cur && cur.n === w.n ? { ...cur, msgs: [...cur.msgs, ...more], hasNewer: top < newest && more.length > 0 } : cur));
        })
        .finally(() => (loading.current = false));
    }
  };

  const total = matches.length;
  const hasQuery = text.trim().length > 0;
  const status = failed ? ts('unavailable') : !hasQuery ? '' : total === 0 && !first.current ? ts('none') : total ? ts('count', { pos: idx + 1, total }) : '';

  return (
    <div class="cs-pane" role="search" aria-label={ts('inChat')}>
      <div class="cs-bar">
        <input
          ref={input}
          type="search"
          class="cs-input"
          value={text}
          placeholder={ts('inChatPlaceholder')}
          aria-label={ts('inChatPlaceholder')}
          autocomplete="off"
          autocapitalize="off"
          spellcheck={false}
          enterkeyhint="search"
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              go(e.shiftKey ? idx + 1 : idx - 1); // Enter = next older (like most apps), Shift+Enter = newer
            }
          }}
        />
        <span class="cs-count" role="status" aria-live="polite" data-testid="cs-count">
          {status}
        </span>
        <button type="button" class="icon-btn" aria-label={ts('prev')} disabled={idx <= 0} onClick={() => go(idx - 1)}>
          <IconUp />
        </button>
        <button type="button" class="icon-btn" aria-label={ts('next')} disabled={idx < 0 || idx >= total - 1} onClick={() => go(idx + 1)}>
          <IconDown />
        </button>
        <button type="button" class="icon-btn" aria-label={ts('close')} onClick={onClose}>
          <IconX />
        </button>
      </div>
      {fuzzy && total > 0 && <div class="cs-note">{ts('similar')}</div>}
      <div class="cs-body">
        {win && items.length > 0 && (
          <VirtualList<Item>
            key={win.n}
            items={items}
            keyOf={(i) => i.key}
            estimate={56}
            initial={targetKey ? { key: targetKey, offset: 96 } : 'bottom'}
            apiRef={api}
            onViewport={onViewport}
            isHeader={(i) => i.t === 'date'}
            label={chat.title ?? ''}
            render={(it) => {
              if (it.t === 'date') return <div class="date"><span>{dayLabel(it.ts)}</span></div>;
              if (it.t === 'unread') return null;
              const sender = chat.kind === 'group' && it.first && !it.msg.outgoing ? names.get(it.msg.senderUserId) || null : null;
              const isTarget = win.target !== null && it.msg.seq === win.target;
              const row = it.msg.kind === 'text' && it.msg.state === 'ok' && typeof (it.msg.body as { text?: unknown } | null)?.text === 'string' ? (
                <HlBubble msg={it.msg} first={it.first} last={it.last} sender={sender} q={q} fuzzy={fuzzy} target={isTarget} />
              ) : (
                <Bubble msg={it.msg} first={it.first} last={it.last} fresh={false} sender={sender} locale={lang.value} />
              );
              return isTarget ? <div class={`cs-flash cs-f${flash % 2}`}>{row}</div> : row;
            }}
          />
        )}
      </div>
    </div>
  );
}
