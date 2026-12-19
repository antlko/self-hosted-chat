/**
 * Forward: chat picker (full-screen layer) and the send. Text goes through the public `engine.sendText(..., {fwd})`; attachments are
 * forwarded by reference (same blob and key, a server-side ref per target chat; re-uploaded only when the blob is gone, forwardMedia.ts). The body carries only `fwd: {name}`: a snapshot of the ORIGINAL sender's display name,
 * never an id (docs/PROTOCOL.md 5b, docs/SECURITY.md). Archived chats are listed after the others; closed chats are not listed;
 * chats waiting for a key-change decision are shown disabled.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { chats, engine } from '../../app/state';
import { toast } from '../../app/toast';
import type { ChatSummary, MessageView } from '../../engine';
import { sanitizeFwdName } from '../../engine';
import { t } from '../../i18n';
import { Avatar } from '../../ui/Avatar';
import { avatarSrc } from '../../app/profile';
import { IconClose } from '../../ui/Icons';
import { openOverlay } from '../../ui/overlays';
import './reply.css';
import { forwardFits } from './reply';
import { ms } from './strings';

/** One or several messages (ascending order); `onDone` runs once every copy went out (selection mode leaves then). */
export function openForward(msgs: MessageView[], opener: HTMLElement | null, onDone?: () => void): void {
  openOverlay({
    id: 'forward-message',
    kind: 'dialog',
    label: ms('fwdTitle'),
    render: (close) => <ForwardPicker msgs={msgs} close={close} onDone={onDone} />,
    onClose: () => {
      setTimeout(() => {
        if (opener?.isConnected) opener.focus({ preventScroll: true });
      }, 0);
    },
  });
}

/** Name to show on the forwarded copy: the header of an already forwarded message is kept (re-forwarding never replaces it by ours). */
export async function forwardName(msg: MessageView): Promise<string> {
  const kept = (msg.body as { fwd?: { name: string } } | null)?.fwd?.name;
  let name = kept ?? '';
  if (!name) {
    if (msg.outgoing) name = (await engine.getProfile().catch(() => undefined))?.name ?? '';
    const chat = engine.getChat(msg.chatId);
    if (!name) name = chat?.members.find((m) => m.userId === msg.senderUserId)?.name ?? '';
  }
  return sanitizeFwdName(name) || ms('unknown');
}

/** Sends copies into every target. Never throws; resolves with the chats that failed (the others are queued: retry only the failed ones). */
export async function forwardMessage(msg: MessageView, targets: string[]): Promise<string[]> {
  const body = msg.body;
  if (!body || (body.t !== 'text' && body.t !== 'photo' && body.t !== 'file' && body.t !== 'voice' && body.t !== 'vnote' && body.t !== 'todo' && body.t !== 'article')) return targets;
  if (!forwardFits(msg)) return targets;
  const fwd = { name: await forwardName(msg) };
  if (body.t === 'todo' || body.t === 'article') {
    // a checklist goes as a fresh unchecked copy of its CURRENT rows (never the other people's ticks); an article as it is. Polls are not forwardable.
    let copy: { title: string; items: { id: string; text: string }[]; shared: boolean } | null = null;
    let art = body.t === 'article' ? { title: body.title, md: body.md } : null;
    if (body.t === 'article') {
      // the author's latest edit is what gets forwarded
      const { load } = await import('../cards/sync');
      const cur = (await load(msg.chatId)).article(msg);
      if (cur) art = { title: cur.title, md: cur.md };
    }
    if (body.t === 'todo') {
      const { load } = await import('../cards/sync');
      copy = (await load(msg.chatId)).todoCopy(msg);
      if (!copy) return targets;
    }
    const failed: string[] = [];
    for (const id of targets) {
      try {
        if (copy) await engine.sendTodo(id, copy, { fwd });
        else if (art) await engine.sendArticle(id, art, { fwd });
      } catch {
        failed.push(id);
      }
    }
    return failed;
  }
  if (body.t === 'text') {
    const failed: string[] = [];
    for (const id of targets) {
      try {
        await engine.sendText(id, body.text, { fwd });
      } catch {
        failed.push(id);
      }
    }
    return failed;
  }
  try {
    const { forwardMedia } = await import('./forwardMedia');
    return await forwardMedia(body, targets, fwd);
  } catch {
    return targets;
  }
}

/**
 * Several messages, in the given order, into every target. Per target the order is kept and a failure stops that target: later messages are not sent
 * there, so a chat never gets a gap. Resolves with the chats where a copy failed.
 */
export async function forwardMessages(msgs: MessageView[], targets: string[]): Promise<string[]> {
  const failed = new Set<string>();
  for (const m of msgs) {
    const open = targets.filter((id) => !failed.has(id));
    if (!open.length) break;
    for (const id of await forwardMessage(m, open)) failed.add(id);
  }
  return [...failed];
}

function usable(c: ChatSummary): boolean {
  return c.state === 'active';
}

export function ForwardPicker({ msgs, close, onDone }: { msgs: MessageView[]; close: () => void; onDone?: () => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const id = setTimeout(() => search.current?.focus({ preventScroll: true }), 0);
    return () => clearTimeout(id);
  }, []);
  const list = useMemo(() => {
    const all = chats.value.filter(usable);
    const needle = q.trim().toLowerCase();
    const hit = needle ? all.filter((c) => (c.title ?? t('chats.untitled')).toLowerCase().includes(needle)) : all;
    return [...hit.filter((c) => !c.archived), ...hit.filter((c) => c.archived)];
  }, [chats.value, q]);

  const toggle = (c: ChatSummary) => {
    if (c.blockedBy.length) return;
    setSel((s) => (s.includes(c.chatId) ? s.filter((x) => x !== c.chatId) : [...s, c.chatId]));
  };
  const send = async () => {
    if (!sel.length || busy) return;
    setBusy(true);
    const targets = [...sel];
    close();
    const failed = await forwardMessages(msgs, targets);
    if (!failed.length) onDone?.();
    // some copies may already be queued: say exactly how many went, never a blanket failure that invites a duplicating retry
    toast(!failed.length ? ms('fwdDone') : failed.length < targets.length ? ms('fwdPartial', { done: targets.length - failed.length, total: targets.length }) : ms('fwdFail'));
  };

  return (
    <div class="fw">
      <div class="fw-bar">
        <button type="button" class="icon-btn" aria-label={ms('fwdCancel')} onClick={close}>
          <IconClose />
        </button>
        <h2>{ms('fwdTitle')}</h2>
      </div>
      <input ref={search} class="fw-search" type="search" autocomplete="off" placeholder={ms('fwdSearch')} aria-label={ms('fwdSearch')} value={q} onInput={(e) => setQ((e.currentTarget as HTMLInputElement).value)} />
      <ul class="fw-list" role="group" aria-label={ms('fwdTitle')}>
        {list.length === 0 && <li class="muted center pad">{ms('fwdNone')}</li>}
        {list.map((c) => {
          const on = sel.includes(c.chatId);
          const title = c.title ?? t('chats.untitled');
          return (
            <li key={c.chatId}>
              <button type="button" class="fw-row" role="checkbox" aria-checked={on} disabled={c.blockedBy.length > 0} data-chat={c.chatId} onClick={() => toggle(c)}>
                <Avatar id={c.chatId} name={title} size={40} src={avatarSrc(c.chatId, c.avatar, c.avatarKey)} />
                <span class="fw-name">
                  <bdi>{title}</bdi>
                  {(c.archived || c.blockedBy.length > 0) && <span class="fw-sub">{c.blockedBy.length ? ms('fwdBlocked') : ms('fwdArchived')}</span>}
                </span>
                <span class="fw-check" aria-hidden="true">
                  {on ? '✓' : ''}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div class="fw-foot">
        <span aria-live="polite">{sel.length ? ms('fwdSelected', { n: sel.length }) : ''}</span>
        <button type="button" class="btn primary" disabled={!sel.length || busy} onClick={() => void send()}>
          {ms('fwdSend')}
        </button>
      </div>
    </div>
  );
}
