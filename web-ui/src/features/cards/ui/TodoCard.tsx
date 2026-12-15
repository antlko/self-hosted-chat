import './cards.css';
import { useRef, useState } from 'preact/hooks';
import type { MessageView, TodoBody } from '../../../engine';
import { MAX_TODO_TEXT } from '../../../engine';
import { Avatar } from '../../../ui/Avatar';
import { IconMore } from '../../../ui/Icons';
import { cs } from './strings';
import { person, report, useCards } from './use';

function Tick({ on }: { on: boolean }) {
  return (
    <span class={`tc-box${on ? ' on' : ''}`} aria-hidden="true">
      <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <path class="tc-path" d="M3.5 8.5l3 3 6-7" />
      </svg>
    </span>
  );
}

/** The checklist bubble: tappable rows with animated ticks, "3/7", who ticked, "Add item", the author's edit button, retry when a tick was refused. */
export function TodoCard({ msg }: { msg: MessageView }) {
  const cards = useCards(msg.chatId);
  const body = msg.body as TodoBody | null;
  const view = cards?.todo(msg) ?? null;
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const inp = useRef<HTMLInputElement>(null);
  if (!body || body.t !== 'todo') return <span class="muted-text">{cs('todo')}</span>;
  const v = view ?? { title: body.title, items: body.items.map((i): { id: string; text: string; checked: boolean; by?: string } => ({ id: i.id, text: i.text, checked: false })), done: 0, total: body.items.length, canTick: false, canEdit: false, pending: false, failed: false, shared: body.shared, author: msg.senderUserId };
  const sync = async () => import('../sync');

  const tick = async (id: string, on: boolean) => {
    if (!v.canTick || msg.seq === null) return;
    report(await (await sync()).check(msg.chatId, msg, id, on));
  };
  const add = async () => {
    const text = draft.trim();
    if (!text) return setAdding(false);
    setDraft('');
    if (report(await (await sync()).addItems(msg.chatId, msg, [text]))) inp.current?.focus();
  };
  const edit = async () => {
    const { openTodoEditor } = await import('./TodoEditor');
    await openTodoEditor(msg.chatId, '', { msg, title: v.title, items: v.items.map((i) => ({ id: i.id, text: i.text })) });
  };
  const pct = v.total ? Math.round((v.done / v.total) * 100) : 0;
  return (
    <div class={`tc${v.pending ? ' pending' : ''}`} data-testid="todo-card">
      <div class="tc-head">
        <span class="tc-title">
          <bdi>{v.title || cs('todo')}</bdi>
        </span>
        <span class="tc-count" aria-label={cs('progress', { done: v.done, total: v.total })}>
          {v.done}/{v.total}
        </span>
        {v.canEdit && msg.seq !== null && (
          <button type="button" class="tc-edit" aria-label={cs('edit')} onClick={() => void edit()}>
            <IconMore />
          </button>
        )}
      </div>
      <div class="tc-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={cs('todo')}>
        <i style={{ transform: `scaleX(${pct / 100})` }} />
      </div>
      <ul class="tc-list" role="group" aria-label={v.title || cs('todo')}>
        {v.items.map((i) => {
          const who = i.checked && i.by ? person(msg.chatId, i.by) : null;
          return (
            <li key={i.id}>
              <button
                type="button"
                class={`tc-row${i.checked ? ' done' : ''}`}
                role="checkbox"
                aria-checked={i.checked}
                aria-disabled={!v.canTick}
                onClick={() => void tick(i.id, !i.checked)}
                title={who ? cs('ticked', { name: who.name }) : undefined}
              >
                <Tick on={i.checked} />
                <span class="tc-text">
                  <bdi>{i.text}</bdi>
                </span>
                {who && (
                  <span class="tc-by" aria-label={cs('ticked', { name: who.name })}>
                    <Avatar id={i.by!} name={who.name} size={18} src={who.src} />
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {v.canTick && msg.seq !== null && (adding ? (
        <div class="tc-add-row">
          <input
            ref={(el) => {
              if (el && !el.dataset.f) {
                el.dataset.f = '1';
                el.focus({ preventScroll: true });
              }
            }}
            class="tc-add-in"
            type="text"
            value={draft}
            maxLength={MAX_TODO_TEXT}
            enterkeyhint="done"
            aria-label={cs('todoNew')}
            placeholder={cs('todoNew')}
            onInput={(e) => setDraft((e.currentTarget as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.isComposing) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                void add();
              } else if (e.key === 'Escape') {
                e.stopPropagation();
                setAdding(false);
                setDraft('');
              }
            }}
            onBlur={() => !draft.trim() && setAdding(false)}
          />
        </div>
      ) : (
        <button type="button" class="tc-add" onClick={() => setAdding(true)}>
          + {cs('todoAdd')}
        </button>
      ))}
      {v.failed && (
        <button type="button" class="tc-retry" onClick={() => void sync().then((s) => s.retry(msg.chatId))}>
          {cs('notSent')}
        </button>
      )}
    </div>
  );
}
